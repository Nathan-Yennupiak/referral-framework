"""M5a: peak memory per container, and proposed container limits, from a run's raw samples.

Usage:  python analysis/m5a_memory.py <run dir>

Reads <run dir>/resources.csv (every sample, from packages/metrics) and <run dir>/phases.csv, and writes:
  peaks.csv    peak and median memory per container, overall and per phase
  limits.json  the proposed memory limit per container, with the rule that produced it
  projection.json  the measured peaks scaled to M5b's design (5 peers, 4 orderers, 5 chaincode containers), per role.
               A projection, not a measurement: the gateways are not part of M5a and are not included
It prints the same table. Nothing here is typed in by hand: every number comes from the samples (SPEC.md rule 1).

Proposed limit (a CONFIG rule, docs/plans/M5a.md Section 2.6): the larger of 1.5 x peak and peak + 64 MiB, rounded up
to a multiple of 32 MiB. Chaincode containers are keyed by their peer ("chaincode@peer0.org1.example.com"), because
their names carry a package hash that changes with every build. The peers' chaincode build containers (randomly named,
listed in the runner's roles.json) are pooled as "chaincode-build"; Fabric offers no setting to limit them.

Standard library only (Python 3.13).
"""

from __future__ import annotations

import csv
import json
import math
import re
import statistics
import sys
from collections import defaultdict
from pathlib import Path

LIMIT_RULE = "max(1.5 * peak, peak + 64 MiB), rounded up to a multiple of 32 MiB"
HEADROOM_FACTOR = 1.5
HEADROOM_MIN_MIB = 64
ROUND_TO_MIB = 32

_CHAINCODE = re.compile(r"^dev-(peer\d+\.org\d+\.example\.com)-")


def container_key(name: str, roles: dict[str, str] | None = None) -> str:
    m = _CHAINCODE.match(name)
    if m:
        return f"chaincode@{m.group(1)}"
    # The peers' chaincode build containers get random names; the runner records their role in roles.json.
    if roles and roles.get(name) == "chaincode-build":
        return "chaincode-build"
    return name


def proposed_limit_mib(peak_mib: float) -> int:
    if not (peak_mib >= 0 and math.isfinite(peak_mib)):
        raise ValueError(f"invalid peak: {peak_mib}")
    wanted = max(HEADROOM_FACTOR * peak_mib, peak_mib + HEADROOM_MIN_MIB)
    return int(math.ceil(wanted / ROUND_TO_MIB) * ROUND_TO_MIB)


def read_phases(path: Path) -> list[tuple[str, int, int]]:
    with path.open(newline="", encoding="utf-8") as f:
        return [(r["phase"], int(r["start_ms"]), int(r["end_ms"])) for r in csv.DictReader(f)]


def phase_of(t_ms: int, phases: list[tuple[str, int, int]]) -> str:
    for name, start, end in phases:
        if start <= t_ms <= end:
            return name
    return "(between phases)"


def analyse(run_dir: Path) -> dict:
    phases = read_phases(run_dir / "phases.csv")
    roles_file = run_dir / "roles.json"
    roles = json.loads(roles_file.read_text(encoding="utf-8")) if roles_file.exists() else {}
    samples: dict[str, list[float]] = defaultdict(list)
    by_phase: dict[str, dict[str, float]] = defaultdict(dict)
    limit_seen: dict[str, float] = {}
    with (run_dir / "resources.csv").open(newline="", encoding="utf-8") as f:
        for r in csv.DictReader(f):
            if r["mem_mib"] == "":
                continue
            key = container_key(r["container"], roles)
            mem = float(r["mem_mib"])
            samples[key].append(mem)
            ph = phase_of(int(r["t_ms"]), phases)
            by_phase[key][ph] = max(by_phase[key].get(ph, 0.0), mem)
            limit_seen[key] = float(r["mem_limit_mib"])
    if not samples:
        raise SystemExit(f"no samples in {run_dir / 'resources.csv'}")
    rows = []
    for key in sorted(samples):
        values = samples[key]
        peak = max(values)
        rows.append(
            {
                "container": key,
                "samples": len(values),
                "peak_mib": round(peak, 3),
                "median_mib": round(statistics.median(values), 3),
                "limit_seen_mib": round(limit_seen[key], 3),
                "proposed_limit_mib": proposed_limit_mib(peak),
                "peak_by_phase_mib": {p: round(v, 3) for p, v in sorted(by_phase[key].items())},
            }
        )
    return {"rule": LIMIT_RULE, "rows": rows, "phases": [p[0] for p in phases]}


# M5b's design (SPEC.md Section 10.1): five organisations with one peer each, four orderers, one chaincode container
# per peer. Gateways (one per member) are not measured in M5a and are left out.
M5B_COUNTS = {"peer": 5, "orderer": 4, "chaincode": 5}


def projection(result: dict, roles: dict[str, str]) -> dict:
    """The largest measured peak and proposed limit per role, times M5b's count of that role."""
    per_role: dict[str, dict[str, float]] = {}
    for r in result["rows"]:
        key = r["container"]
        role = "chaincode" if key.startswith("chaincode@") else roles.get(key, "other")
        if role not in M5B_COUNTS:
            continue
        cur = per_role.setdefault(role, {"peak_mib": 0.0, "limit_mib": 0})
        cur["peak_mib"] = max(cur["peak_mib"], r["peak_mib"])
        cur["limit_mib"] = max(cur["limit_mib"], r["proposed_limit_mib"])
    missing = sorted(set(M5B_COUNTS) - set(per_role))
    if missing:
        raise SystemExit(f"no samples for role(s) {missing}; cannot project")
    out = {"counts": M5B_COUNTS, "per_role": {}, "excluded": "gateways (not part of M5a); chaincode build containers (deploy only)"}
    total_peak = 0.0
    total_limit = 0
    for role, n in M5B_COUNTS.items():
        v = per_role[role]
        out["per_role"][role] = {"count": n, "peak_mib": v["peak_mib"], "limit_mib": v["limit_mib"],
                                 "total_peak_mib": round(n * v["peak_mib"], 1), "total_limit_mib": n * v["limit_mib"]}
        total_peak += n * v["peak_mib"]
        total_limit += n * v["limit_mib"]
    out["total_peak_mib"] = round(total_peak, 1)
    out["total_limit_mib"] = total_limit
    return out


def write_outputs(run_dir: Path, result: dict) -> None:
    phases = result["phases"]
    with (run_dir / "peaks.csv").open("w", newline="", encoding="utf-8") as f:
        w = csv.writer(f, lineterminator="\n")
        w.writerow(["container", "samples", "peak_mib", "median_mib", "limit_seen_mib", "proposed_limit_mib"]
                   + [f"peak_{p}_mib" for p in phases])
        for r in result["rows"]:
            w.writerow([r["container"], r["samples"], r["peak_mib"], r["median_mib"], r["limit_seen_mib"],
                        r["proposed_limit_mib"]] + [r["peak_by_phase_mib"].get(p, "") for p in phases])
    limits = {
        "rule": result["rule"],
        "source": str(run_dir.name),
        "limitsMiB": {r["container"]: r["proposed_limit_mib"] for r in result["rows"]},
        "peaksMiB": {r["container"]: r["peak_mib"] for r in result["rows"]},
    }
    (run_dir / "limits.json").write_text(json.dumps(limits, indent=2) + "\n", encoding="utf-8", newline="\n")


def main(argv: list[str]) -> int:
    if len(argv) != 2:
        print(__doc__)
        return 2
    run_dir = Path(argv[1])
    result = analyse(run_dir)
    write_outputs(run_dir, result)
    roles_file = run_dir / "roles.json"
    proj = None
    if roles_file.exists():
        roles = json.loads(roles_file.read_text(encoding="utf-8"))
        proj = projection(result, roles)
        (run_dir / "projection.json").write_text(json.dumps(proj, indent=2) + "\n", encoding="utf-8", newline="\n")
    print(f"{'container':<42} {'samples':>7} {'peak MiB':>9} {'median':>8} {'limit':>7}")
    for r in result["rows"]:
        print(f"{r['container']:<42} {r['samples']:>7} {r['peak_mib']:>9.1f} {r['median_mib']:>8.1f} {r['proposed_limit_mib']:>7}")
    total_peak = sum(r["peak_mib"] for r in result["rows"])
    total_limit = sum(r["proposed_limit_mib"] for r in result["rows"])
    print(f"{'sum of per-container peaks / limits':<42} {'':>7} {total_peak:>9.1f} {'':>8} {total_limit:>7}")
    print(f"rule: {result['rule']}")
    if proj:
        print("projection to M5b's design (5 peers, 4 orderers, 5 chaincode; gateways not included):")
        for role, v in proj["per_role"].items():
            print(f"  {role:<10} {v['count']} x peak {v['peak_mib']:.1f} = {v['total_peak_mib']:.1f} MiB;"
                  f" {v['count']} x limit {v['limit_mib']} = {v['total_limit_mib']} MiB")
        print(f"  total: peaks {proj['total_peak_mib']:.1f} MiB, limits {proj['total_limit_mib']} MiB")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
