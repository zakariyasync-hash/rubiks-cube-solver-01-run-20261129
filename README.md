# Six-View Two-Phase — best Rubik's Cube solver

[![make.fun · rubiks-cube-solver-01-run-20261129](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/zakariyasync-hash/rubiks-cube-solver-01-run-20261129/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/zakariyasync-hash/rubiks-cube-solver-01-run-20261129/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)

A Rubik's Cube solver in one file, `main.ts`, for the make.fun bounty
[Build the best Rubik's Cube solver, 29 November 2026](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129).
Node 22 runs it as `node /bot/main.ts`: it reads `/input/<id>/cube.txt` and
writes `/output/<id>/solution.txt` for every instance of a set of ten.

## How it works

Herbert Kociemba's two-phase algorithm, implemented from the published
description: a cube in cubie form, phase 1 searching (IDA\* with pruning
tables) to the subgroup H = ⟨U, D, R2, L2, F2, B2⟩, phase 2 finishing inside
H with its ten moves. The search keeps going after its first solution for
shorter ones, as Kociemba's own Cube Explorer does, until a fixed node budget
is spent.

What beats the house baseline — a first-solution two-phase run capped at 22
moves — is breadth, not a new algorithm. Each cube is solved from six views:
the cube itself, its inverse, and both of those conjugated by the two
120-degree rotations about the URF–DBL body diagonal. The shortest of the six
wins. The budget is counted in search nodes, never in wall-clock time, so two
runs write the same bytes: no clock, no randomness, no network, no files
outside `/bot`, `/input`, `/output`.

Budget per cube: a screen of 2,000,000 nodes per view, then a deepening of
8,000,000 nodes on the two most promising views. The whole set costs about
17 seconds here, inside the 60-second wall.

## Practice set

Scored with the kit's own scorer on the practice set:

| | score | mean solution |
|---|---|---|
| This entry | **715,552** | 18.5 moves |
| House baseline (two-phase 1.0.0) | 564,967 | 21.8 moves |

All ten practice instances answered in the stated format and verified to
solve their cubes (per-instance: 16, 19, 18, 20, 17, 19, 20, 19, 20, 17
moves against pars 14, 15, 14, 14, 16, 14, 14, 15, 16, 15). Two runs of the
program on the practice set produce byte-identical outputs.

## Files

- `main.ts` — the whole solver: cube model, Kociemba coordinates, move and
  pruning tables built at startup, the two-phase search, the six-view driver,
  and the entry point. Plain JavaScript syntax in a `.ts` file (Node 22 runs
  it as it is); only `node:fs`, `node:path`, `node:url` are imported.
- `LICENSE` — MIT.

## Run it locally

```sh
mkdir -p out
MAKEFUN_INPUT_DIR=<kit>/practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```
