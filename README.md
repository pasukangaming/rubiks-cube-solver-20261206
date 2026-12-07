# Rubik's Cube Solver — make.fun bounty entry

[![make.fun bounty](https://img.shields.io/badge/make.fun-bounty-blue)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![GitHub repo size](https://img.shields.io/github/repo-size/pasukangaming/rubiks-cube-solver-20261206)](https://github.com/pasukangaming/rubiks-cube-solver-20261206)
[![GitHub last commit](https://img.shields.io/github/last-commit/pasukangaming/rubiks-cube-solver-20261206)](https://github.com/pasukangaming/rubiks-cube-solver-20261206/commits/main)

A deterministic Kociemba two-phase solver for the 3×3×3 cube, written from scratch
in a single `main.ts` (Node 22, no dependencies, no network, no clock, no randomness).

## How it works

- **Coordinates.** Each cube is tracked by twist (3⁷), flip (2¹¹) and slice (C(12,4))
  coordinates for phase 1, and by corner permutation (8!), the eight U/D edge
  permutation (8!) and the middle-slice permutation (4!) for phase 2.
- **Tables built at runtime.** Move tables for every coordinate, then pruning
  tables by breadth-first search from the solved state: slice×twist, slice×flip,
  twist×flip for phase 1, and corner×slice plus edge×slice for phase 2.
- **Search.** Phase 1 is an iterative-deepening search into the G1 subgroup,
  collecting up to 10,000 distinct G1 states (deduplicated, and pruned so
  opposite-face moves only ever appear in canonical order, which removes
  commuting duplicates). Each state is ranked by its lower bound on the total
  length, and phase 2 is tried against rising total targets (18, 19, …) with the
  phase-2 lower bound as a cheap pre-filter, so the first total that yields a
  solution is the shortest found. All budgets are node counts, so two runs write
  byte-identical output.

## Practice-set results

| instance | moves | par | points |
|----------|------:|----:|-------:|
| i001 | 20 | 16 | 712 |
| i002 | 20 | 14 | 592 |
| i003 | 20 | 15 | 650 |
| i004 | 20 | 14 | 592 |
| i005 | 19 | 16 | 767 |
| i006 | 20 | 14 | 592 |
| i007 | 21 | 16 | 664 |
| i008 | 18 | 15 | 756 |
| i009 | 19 | 15 | 699 |
| i010 | 20 | 15 | 650 |

Mean 19.7 moves, practice score **667,388** of 1,000,000, in about 8 seconds for
the whole set on this machine (limit 60 s, 1 CPU, 512 MB).

## Running it

```
node /bot/main.ts
```

It reads `/input/<id>/cube.txt` for every instance and writes
`/output/<id>/solution.txt` for each. `MAKEFUN_INPUT_DIR` and
`MAKEFUN_OUTPUT_DIR` override the paths, as in the kit's starter.

## License

MIT — see [LICENSE](LICENSE).
