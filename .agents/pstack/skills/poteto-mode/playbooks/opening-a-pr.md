### Opening a PR

Invoked at the end of every other playbook.

Work from a git worktree off trunk (`origin/main` in my-agent), and keep unrelated work out of it. Rebase into small, landable commits. Reread the diff before commit and delete dead code, needless layers, and narration. In my-agent, run `.agents/bin/workflow guard commit` (PR size and evidence) before the commit.

Title: `type(scope): subject`, naming a real symbol when one carries the change. Body: in my-agent, fill `.github/pull_request_template.md` in plain, easy-to-read Korean (short sentences, one item per line, explain jargon), dropping empty sections: `## 왜 바꿨나요`, `## 무엇이 바뀌나요`, `## 바뀌지 않는 것`, `## 확인한 방법`, `## 화면 증거` (Drive links and the GitHub issue comment), `## 조심할 점`.

Stack follow-ups by base branch. Open PRs ready with `gh pr create` without `--draft`. Base is `main` in my-agent. Opening a PR does not start a babysit.
