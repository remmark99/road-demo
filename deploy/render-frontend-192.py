"""Render the 192 Dokploy raw stack. Never open the env file or mount sources."""
import argparse
import json
import re
from pathlib import Path
from string import Template


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for key in ("image", "node", "runtime-env", "license", "hardware-id"):
        parser.add_argument("--" + key, required=True)
    args = parser.parse_args()
    params = {k.upper(): v for k, v in vars(args).items()}
    if not re.fullmatch(r"[a-z0-9][a-z0-9./:_-]*@sha256:[0-9a-f]{64}", args.image):
        parser.error("image must be a repository pinned by sha256 digest")
    if not re.fullmatch(r"[a-z0-9]{25}", args.node):
        parser.error("expected a Swarm node ID")
    for k in ("RUNTIME_ENV", "LICENSE", "HARDWARE_ID"):
        if not re.fullmatch(r"/(?:[A-Za-z0-9._-]+/)*[A-Za-z0-9._-]+", params[k]) or set(params[k].split("/")) & {".", ".."}:
            parser.error(k + " must be a simple absolute host path")
    template = Path(__file__).with_name("frontend-192.stack.json").read_text()
    print(json.dumps(json.loads(Template(template).substitute(params)), indent=2))


if __name__ == "__main__":
    main()
