"""Tests for m5a_memory.py.  Run:  python -m unittest discover -s analysis -p "test_*.py" """

import json
import tempfile
import unittest
from pathlib import Path

import m5a_memory as m


class ProposedLimit(unittest.TestCase):
    def test_small_peaks_get_at_least_64_mib_headroom(self):
        # 1.5 x 40 = 60 < 40 + 64 = 104 -> 128 (next multiple of 32)
        self.assertEqual(m.proposed_limit_mib(40.0), 128)

    def test_large_peaks_get_half_again(self):
        # 1.5 x 300 = 450 > 364 -> 480
        self.assertEqual(m.proposed_limit_mib(300.0), 480)

    def test_exact_multiples_are_kept(self):
        # 1.5 x 128 = 192 (a multiple of 32) > 192? equal: max(192, 192) = 192
        self.assertEqual(m.proposed_limit_mib(128.0), 192)

    def test_limit_always_exceeds_peak(self):
        for peak in [0.0, 0.5, 1, 31.9, 64, 100.1, 999.9, 4096]:
            limit = m.proposed_limit_mib(peak)
            self.assertGreaterEqual(limit, peak + 64)
            self.assertGreaterEqual(limit, 1.5 * peak)
            self.assertEqual(limit % 32, 0)

    def test_rejects_nonsense(self):
        for bad in [float("nan"), float("inf"), -1.0]:
            with self.assertRaises(ValueError):
                m.proposed_limit_mib(bad)


class ContainerKey(unittest.TestCase):
    def test_chaincode_containers_are_keyed_by_peer(self):
        self.assertEqual(
            m.container_key("dev-peer0.org1.example.com-hello_1.0-9f3c1d2e"), "chaincode@peer0.org1.example.com"
        )

    def test_build_containers_are_pooled_by_role(self):
        self.assertEqual(m.container_key("pensive_mahavira", {"pensive_mahavira": "chaincode-build"}), "chaincode-build")
        self.assertEqual(m.container_key("pensive_mahavira", {}), "pensive_mahavira")

    def test_other_containers_keep_their_name(self):
        self.assertEqual(m.container_key("orderer2.example.com"), "orderer2.example.com")


class Analyse(unittest.TestCase):
    def test_peaks_and_phases_from_samples(self):
        with tempfile.TemporaryDirectory() as d:
            run = Path(d)
            (run / "phases.csv").write_text(
                "phase,start_utc,end_utc,start_ms,end_ms\nup,a,b,0,1000\nload,c,d,2000,3000\n", encoding="utf-8"
            )
            (run / "resources.csv").write_text(
                "utc,t_ms,container,mem_mib,mem_limit_mib,cpu_pct,pids\n"
                "x,500,peer0.org1.example.com,50.0,7791.6,1.0,10\n"
                "x,2500,peer0.org1.example.com,90.0,7791.6,5.0,12\n"
                "x,2600,dev-peer0.org1.example.com-hello_1.0-abc,30.0,2048.0,2.0,8\n"
                "x,2700,peer0.org1.example.com,,7791.6,,\n",
                encoding="utf-8",
            )
            result = m.analyse(run)
            m.write_outputs(run, result)
            rows = {r["container"]: r for r in result["rows"]}
            self.assertEqual(rows["peer0.org1.example.com"]["peak_mib"], 90.0)
            self.assertEqual(rows["peer0.org1.example.com"]["samples"], 2)
            self.assertEqual(rows["peer0.org1.example.com"]["peak_by_phase_mib"], {"up": 50.0, "load": 90.0})
            self.assertEqual(rows["chaincode@peer0.org1.example.com"]["limit_seen_mib"], 2048.0)
            limits = json.loads((run / "limits.json").read_text(encoding="utf-8"))
            self.assertEqual(limits["limitsMiB"]["peer0.org1.example.com"], 160)  # max(135, 154) -> 160
            self.assertEqual(limits["limitsMiB"]["chaincode@peer0.org1.example.com"], 96)  # 94 -> 96
            self.assertTrue((run / "peaks.csv").read_text(encoding="utf-8").startswith("container,samples,peak_mib"))


class Projection(unittest.TestCase):
    def test_scales_the_largest_peak_per_role(self):
        result = {"rows": [
            {"container": "peer0.org1.example.com", "peak_mib": 150.0, "proposed_limit_mib": 256},
            {"container": "peer0.org2.example.com", "peak_mib": 160.0, "proposed_limit_mib": 256},
            {"container": "orderer.example.com", "peak_mib": 40.0, "proposed_limit_mib": 128},
            {"container": "chaincode@peer0.org1.example.com", "peak_mib": 80.0, "proposed_limit_mib": 160},
            {"container": "chaincode-build", "peak_mib": 99.0, "proposed_limit_mib": 192},
        ]}
        roles = {"peer0.org1.example.com": "peer", "peer0.org2.example.com": "peer", "orderer.example.com": "orderer"}
        p = m.projection(result, roles)
        self.assertEqual(p["per_role"]["peer"]["total_peak_mib"], 800.0)
        self.assertEqual(p["total_peak_mib"], 5 * 160 + 4 * 40 + 5 * 80)
        self.assertEqual(p["total_limit_mib"], 5 * 256 + 4 * 128 + 5 * 160)

    def test_refuses_without_every_role(self):
        with self.assertRaises(SystemExit):
            m.projection({"rows": [{"container": "orderer.example.com", "peak_mib": 1.0, "proposed_limit_mib": 96}]},
                         {"orderer.example.com": "orderer"})


if __name__ == "__main__":
    unittest.main()
