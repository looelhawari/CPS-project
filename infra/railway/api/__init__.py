# infra/railway/api/__init__.py (owner: WS2) — SEC (Signalling Equipment Controller) API package.
#
# WHY this is a package and not one flat script: the SEC is the only writable
# surface of the railway lab, so the pieces that decide *whether* a command is
# allowed must be readable on their own. roles.py (who may do what), validate.py
# (what a well-formed command looks like) and audit.py (what we record either
# way) are each small enough to review in one sitting; server.py only wires
# them to HTTP. The engine itself lives in WS1's railsim package and is never
# modified from here — this package owns transport, authorisation and audit.
#
# Container layout (see infra/plc/Dockerfile): this tree is copied to
# /opt/sec/railapi and started with `python3 -m railapi.server`, so every
# intra-package import below is relative and the directory name is irrelevant.
# Locally: PYTHONPATH=infra/railway python -m api.server
