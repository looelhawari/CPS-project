# infra/railway/sim/tests/__init__.py (owner: WS1) — makes the suite discoverable.
#
# WHY this file exists at all:
# `python -m unittest` (the one command the deliverable promises) discovers from the
# current directory and will only walk into a directory that is an importable package.
# Without this file discovery stops with "Start directory is not importable", so the
# empty-looking package is load-bearing. Run the suite from infra/railway/sim with:
#     python -m unittest
