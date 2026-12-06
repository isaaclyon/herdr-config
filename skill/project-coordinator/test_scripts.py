import json
import os
import stat
import subprocess
import tempfile
import unittest
from pathlib import Path

SKILL_DIR = Path(__file__).resolve().parent


def write_fake_hc(bin_dir: Path, log_file: Path, get_payload: dict | None = None) -> None:
    hc_path = bin_dir / "hc"
    payload = json.dumps(get_payload or {})
    hc_path.write_text(
        f"""#!/usr/bin/env python3
import json, sys
args = sys.argv[1:]
with open({str(log_file)!r}, "a", encoding="utf-8") as f:
    f.write(json.dumps(args) + "\\n")
if args and args[0] == "run":
    print(json.dumps({{"address": "t99", "state": "live"}}))
elif args and args[0] == "get":
    print({payload!r})
else:
    print("ok")
""",
        encoding="utf-8",
    )
    hc_path.chmod(hc_path.stat().st_mode | stat.S_IEXEC)


class ProjectCoordinatorScriptsTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.repo = self.root / "demo-repo"
        self.repo.mkdir()
        subprocess.run(["git", "init", "-b", "main"], cwd=self.repo, check=True, capture_output=True)
        subprocess.run(["git", "config", "user.email", "test@example.com"], cwd=self.repo, check=True)
        subprocess.run(["git", "config", "user.name", "Test"], cwd=self.repo, check=True)
        (self.repo / "README.md").write_text("# demo\n", encoding="utf-8")
        subprocess.run(["git", "add", "README.md"], cwd=self.repo, check=True)
        subprocess.run(["git", "commit", "-m", "init"], cwd=self.repo, check=True, capture_output=True)

        self.projects_dir = self.root / "projects"
        self.worktrees_dir = self.root / "worktrees"
        self.bin_dir = self.root / "bin"
        self.bin_dir.mkdir()
        self.hc_log = self.root / "hc.log"

        self.env = os.environ.copy()
        self.env["PATH"] = f"{self.bin_dir}:{self.env['PATH']}"
        self.env["HERDR_PROJECTS_DIR"] = str(self.projects_dir)
        self.env["HERDR_WORKTREES_DIR"] = str(self.worktrees_dir)

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_memory_hard_300_line_limit(self) -> None:
        init = subprocess.run(
            [str(SKILL_DIR / "memory.sh"), "init", "Demo Project"],
            env=self.env,
            check=True,
            capture_output=True,
            text=True,
        )
        mem_path = Path(init.stdout.strip())
        self.assertTrue(mem_path.exists())

        ok = subprocess.run(
            [str(SKILL_DIR / "memory.sh"), "check", "Demo Project"],
            env=self.env,
            capture_output=True,
            text=True,
        )
        self.assertEqual(ok.returncode, 0)
        self.assertIn("/300", ok.stdout)

        # Exactly 300 lines passes
        mem_path.write_text("line\n" * 300, encoding="utf-8")
        exact = subprocess.run(
            [str(SKILL_DIR / "memory.sh"), "check", "Demo Project"],
            env=self.env,
            capture_output=True,
            text=True,
        )
        self.assertEqual(exact.returncode, 0)
        self.assertEqual(exact.stdout.strip(), "300/300")

        # 301 lines fails
        mem_path.write_text("line\n" * 301, encoding="utf-8")
        over = subprocess.run(
            [str(SKILL_DIR / "memory.sh"), "check", "Demo Project"],
            env=self.env,
            capture_output=True,
            text=True,
        )
        self.assertNotEqual(over.returncode, 0)
        self.assertIn("hard limit: 300", over.stderr)

    def test_spawn_thread_creates_worktree_and_passes_flags(self) -> None:
        write_fake_hc(self.bin_dir, self.hc_log)
        res = subprocess.run(
            [
                str(SKILL_DIR / "spawn-thread.sh"),
                "--project", "Demo Project",
                "--repo", str(self.repo),
                "--branch", "feat/auth",
                "--task", "Add OAuth login",
                "--model", "anthropic/claude-sonnet-4-5",
                "--thinking", "high",
                "--prompt", "Implement OAuth login and tests.",
            ],
            env=self.env,
            check=True,
            capture_output=True,
            text=True,
        )
        out = json.loads(res.stdout)
        self.assertEqual(out["address"], "t99")
        self.assertEqual(out["project"], "demo-project")
        self.assertEqual(out["branch"], "feat/auth")
        self.assertTrue(Path(out["worktree"]).is_dir())

        hc_calls = [json.loads(line) for line in self.hc_log.read_text(encoding="utf-8").splitlines()]
        self.assertEqual(len(hc_calls), 1)
        args = hc_calls[0]
        self.assertIn("--bg", args)
        self.assertIn("--keep", args)
        self.assertIn("--outlive-parent", args)
        self.assertIn("project=demo-project", args)
        self.assertIn("role=worker", args)
        self.assertIn("branch=feat/auth", args)
        self.assertIn("model=anthropic/claude-sonnet-4-5", args)
        self.assertIn("thinking=high", args)
        self.assertIn("task=Add OAuth login", args)

        sep = args.index("--")
        pi_args = args[sep + 1 :]
        self.assertEqual(pi_args[:3], ["env", "HERDR_THREAD_ROLE=worker", "pi-bolt"])
        self.assertIn("--model", pi_args)
        self.assertIn("--thinking", pi_args)
        self.assertIn("--append-system-prompt", pi_args)
        self.assertEqual(pi_args[-1], "Implement OAuth login and tests.")

    def test_spawn_refuses_when_memory_over_300_lines(self) -> None:
        write_fake_hc(self.bin_dir, self.hc_log)
        mem_dir = self.projects_dir / "demo-project"
        mem_dir.mkdir(parents=True)
        (mem_dir / "MEMORY.md").write_text("x\n" * 305, encoding="utf-8")

        res = subprocess.run(
            [
                str(SKILL_DIR / "spawn-thread.sh"),
                "--project", "demo-project",
                "--repo", str(self.repo),
                "--branch", "feat/blocked",
                "--task", "Should not spawn",
            ],
            env=self.env,
            capture_output=True,
            text=True,
        )
        self.assertNotEqual(res.returncode, 0)
        self.assertIn("hard limit: 300", res.stderr)
        self.assertFalse(self.hc_log.exists())
        self.assertFalse((self.worktrees_dir / "demo-repo" / "feat-blocked").exists())

    def test_cleanup_refuses_dirty_worktree_without_force(self) -> None:
        wt = self.worktrees_dir / "demo-repo" / "feat-clean"
        wt.parent.mkdir(parents=True)
        subprocess.run(
            ["git", "-C", str(self.repo), "worktree", "add", "-b", "feat/clean", str(wt)],
            check=True,
            capture_output=True,
        )
        (wt / "dirty.txt").write_text("uncommitted\n", encoding="utf-8")

        write_fake_hc(
            self.bin_dir,
            self.hc_log,
            get_payload={
                "address": "t99",
                "state": "live",
                "labels": {"worktree": str(wt), "repo": str(self.repo)},
            },
        )

        # Without --force: refused
        refused = subprocess.run(
            [str(SKILL_DIR / "cleanup-thread.sh"), "t99"],
            env=self.env,
            capture_output=True,
            text=True,
        )
        self.assertNotEqual(refused.returncode, 0)
        self.assertIn("uncommitted changes", refused.stderr)
        self.assertTrue(wt.exists())

        # With --force: succeeds and removes worktree
        forced = subprocess.run(
            [str(SKILL_DIR / "cleanup-thread.sh"), "t99", "--force"],
            env=self.env,
            check=True,
            capture_output=True,
            text=True,
        )
        self.assertIn("Cleaned up thread t99", forced.stdout)
        self.assertFalse(wt.exists())


if __name__ == "__main__":
    unittest.main()
