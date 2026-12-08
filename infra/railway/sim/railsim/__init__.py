# infra/railway/sim/railsim/__init__.py (owner: WS1) — the railway simulation engine package.
#
# WHY this package exports only the Engine and the version:
# Contract section 8 gives WS2 one thing to code against: Engine. Everything else
# here (the invariants, the route manager, the mover) is an implementation detail
# that the API must not reach into, because a second writer to the state would make
# the safety log a partial record. Importing a submodule directly is fine for the
# TESTS — they are supposed to poke at individual invariants — but the service path
# goes through Engine.
#
# Stdlib only, no package metadata, no setup.py: the container copies the directory
# and runs `python -m railsim...` style imports from infra/railway/sim (see the
# Dockerfile owned by WS2). `python -m unittest discover` from this directory finds
# the suite in tests/ for the same reason.
from .engine import Engine

__all__ = ["Engine", "ENGINE_VERSION"]

ENGINE_VERSION = "1.0.0"
