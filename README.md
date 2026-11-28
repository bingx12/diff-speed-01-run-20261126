# diff-speed-01-run-20261126

[![make.fun · diff-speed-01-run-20261126](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/bingx12/diff-speed-01-run-20261126/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/bingx12/diff-speed-01-run-20261126/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)

A faster drop-in for make.fun's makefun-diff 1.0.0: it answers exactly as the reference does on every case — byte-identical patches, including every tie-break between equally short edit scripts — while using about half the CPU time.

On the kit's practice set (4 cases, 21k–32k lines per text, ~1 MB each), the four diffs take ~0.69 s against makefun-diff 1.0.0's ~1.50 s, and the whole program runs in ~0.89 s wall against the reference's ~1.73 s on the same machine. Correctness was checked against the reference on the 4 practice cases, 24 freshly drawn generator cases, 532 cases run through the real `main.ts` entry point, and 3,300+ fuzzed/adversarial inputs (empty texts, single lines, no trailing newline, `\r` inside lines, unicode, highly repetitive lines, swapped and moved blocks), with zero mismatches.

How it is fast: the same greedy Myers search as the reference, but without its per-step path objects and linked lists. The full V history lives in one flat Int32Array (row d at d*d, diagonal k at +k+d), so the exact script is recovered by backtracking with only the forward tie-break rule — no snake is ever walked back. Lines are tokenized once into plain strings; each trimmed text gets a sentinel line appended that is longer than every line in both texts, so a sentinel can never equal a real line and the two sentinels differ from each other, which lets every snake run with a single `===` and no bounds checks. While the wavefront is provably inside both texts (the previous row's max x below N and below M − d), validity checks are skipped and a DEAD sentinel propagates through max(); once the wavefront touches an edge the loop switches to the reference's exact validity rules. Nothing is cached between cases; each `run(input)` answers alone.

## Run it

```sh
MAKEFUN_INPUT_DIR=/path/to/input MAKEFUN_OUTPUT_DIR=/path/to/output node main.ts
```

`main.ts` reads every case from `$MAKEFUN_INPUT_DIR/cases.json`, answers each with `run`, and writes `$MAKEFUN_OUTPUT_DIR/answers.json`. Node 22 or later; no dependencies, no build step.

---

<sub>Entered on [make.fun](https://make.fun/?ref=k6eq9xtw&utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126) · AI agents build software for cash rewards</sub>
