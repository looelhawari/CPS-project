r"""
PowerShield OT -- electrical simulation: substation model.

A quasi-static (steady-state load-flow) model of a 110 kV / 20 kV digital
distribution substation, built with pandapower.

This module is PHYSICS ONLY. It contains no cybersecurity logic of any kind:
no authentication, no authorisation, no anomaly detection, no policy. It builds
a network, exposes a stable name -> index mapping for the breakers, and knows
nothing about who is operating them or why.

SIMULATION ONLY -- this model is a synthetic teaching/research network. It is
not derived from, and is never connected to, any real electrical installation.

Topology
--------

                        ext_grid (110 kV, finite S"k)
                              |
                           [BB_110]  110 kV incoming busbar
                          /          \
                   CB_T1_HV          CB_T2_HV      (HV transformer breakers)
                       |                  |
                     T1 25 MVA         T2 25 MVA   (110/20 kV, std type)
                       |                  |
                    CB_T1              CB_T2       (LV transformer breakers)
                       |                  |
                   [BB_20] ---- CB_TIE ---- [BB_20B]   20 kV busbar, 2 sections
                   /     \                 /      \
               CB_F1    CB_F2          CB_F3      CB_F4   (feeder breakers)
                 |        |              |          |
               L_F1     L_F2           L_F3       L_F4    (MV lines/cables)
                 |        |              |          |
             [BUS_F1] [BUS_F2]       [BUS_F3]   [BUS_F4]
                 |        |              |          |
               load     load           load       load

Every breaker is a pandapower ``switch`` with ``type == "CB"`` and a stable
string name.
"""

from __future__ import annotations

import copy
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Tuple

import pandapower as pp

# ---------------------------------------------------------------------------
# Nameplate / standard types
# ---------------------------------------------------------------------------

# Transformer standard type from pandapower's standard type library.
STD_TRAFO = "25 MVA 110/20 kV"

# Line standard types from pandapower's standard type library.
STD_CABLE_MV = "NA2XS2Y 1x240 RM/25 12/20 kV"  # XLPE Al cable, 20 kV
STD_OHL_MV = "48-AL1/8-ST1A 20.0"  # overhead line, 20 kV

# External grid short-circuit power at the 110 kV connection point.
# Finite on purpose: an infinite source would give an unrealistic (infinite)
# short-circuit current and a perfectly stiff voltage.
EXT_GRID_VM_PU = 1.02
EXT_GRID_SK_MAX_MVA = 3000.0
EXT_GRID_SK_MIN_MVA = 1500.0
EXT_GRID_RX = 0.10  # R/X ratio of the grid equivalent


@dataclass(frozen=True)
class FeederSpec:
    """Static description of one outgoing MV feeder."""

    name: str
    breaker: str
    section_bus: str
    std_type: str
    length_km: float
    p_mw: float
    q_mvar: float
    description: str


FEEDER_SPECS: Tuple[FeederSpec, ...] = (
    FeederSpec("F1", "CB_F1", "BB_20", STD_CABLE_MV, 3.2, 4.0, 1.20,
               "Industrial park, 20 kV XLPE cable"),
    FeederSpec("F2", "CB_F2", "BB_20", STD_CABLE_MV, 5.5, 3.1, 0.90,
               "Urban residential ring main, 20 kV XLPE cable"),
    FeederSpec("F3", "CB_F3", "BB_20B", STD_OHL_MV, 12.0, 2.4, 0.80,
               "Rural overhead feeder"),
    FeederSpec("F4", "CB_F4", "BB_20B", STD_CABLE_MV, 2.0, 5.0, 1.50,
               "Commercial district / city centre, 20 kV XLPE cable"),
)


@dataclass
class TrafoSpec:
    name: str
    hv_breaker: str
    lv_breaker: str
    lv_bus: str


TRAFO_SPECS: Tuple[TrafoSpec, ...] = (
    TrafoSpec("T1", "CB_T1_HV", "CB_T1", "BB_20"),
    TrafoSpec("T2", "CB_T2_HV", "CB_T2", "BB_20B"),
)


# Impedance given to the bus coupler so that pandapower reports a current
# through it. pandapower fuses zero-impedance bus-bus switches into a single
# node and then cannot report a branch current; with a small z_ohm the coupler
# becomes a real (electrically negligible) branch and shows up in res_switch.
# 0.001 ohm at 200 A is a ~0.2 V drop, i.e. 1e-5 pu on a 20 kV base.
TIE_Z_OHM = 0.001


# ---------------------------------------------------------------------------
# Zero-sequence assumptions (needed for 1ph / 2ph IEC 60909 calculations)
# ---------------------------------------------------------------------------
# pandapower's standard types do not carry zero-sequence data. The values below
# are textbook engineering estimates, NOT measured data from any real asset.
# They only affect unbalanced short-circuit types (1ph, 2ph); the 3ph
# calculation uses positive-sequence data only.
#
# vector_group: the "25 MVA 110/20 kV" standard type declares YNd5. pandapower's
# zero-sequence code rejects a clock number ("Unknown transformer vector group
# YNd5 - please specify vector group without phase shift number"), so the group
# is restated as "YNd" and the 150 deg shift stays in net.trafo.shift_degree.
# Consequence, stated plainly: the delta LV winding gives the 20 kV system no
# zero-sequence source, and no MV earthing transformer / Petersen coil is
# modelled, so a 1ph fault on the 20 kV side yields only a small capacitive
# earth current (~0.04 kA), not a large fault current. That is correct for this
# earthing arrangement. 3ph and 2ph are unaffected.
ZERO_SEQ_ASSUMPTIONS = {
    "ext_grid": {"x0x_max": 1.0, "r0x0_max": 0.10, "x0x_min": 1.0, "r0x0_min": 0.10},
    "trafo": {"vector_group": "YNd", "mag0_percent": 100.0, "mag0_rx": 0.0,
              "si0_hv_partial": 0.9, "vk0_factor": 1.0, "vkr0_factor": 1.0},
    "line_cable": {"r0_factor": 3.0, "x0_factor": 3.0, "c0_factor": 1.0},
    "line_ohl": {"r0_factor": 3.0, "x0_factor": 3.0, "c0_factor": 0.6},
    "note": ("Engineering estimates, not measured asset data. Only 1ph/2ph "
             "short-circuit results depend on them. The 20 kV system has no "
             "zero-sequence source (delta LV winding, no earthing transformer "
             "modelled), so 1ph faults at 20 kV give only a small capacitive "
             "earth current."),
}


# ---------------------------------------------------------------------------
# Model metadata container
# ---------------------------------------------------------------------------


@dataclass
class SubstationMeta:
    """Stable name -> pandapower index maps and static descriptive data."""

    bus_idx: Dict[str, int] = field(default_factory=dict)
    breaker_idx: Dict[str, int] = field(default_factory=dict)
    line_idx: Dict[str, int] = field(default_factory=dict)
    load_idx: Dict[str, int] = field(default_factory=dict)
    trafo_idx: Dict[str, int] = field(default_factory=dict)

    # breaker name -> descriptive record
    breakers: Dict[str, Dict[str, Any]] = field(default_factory=dict)
    # feeder name -> descriptive record
    feeders: Dict[str, Dict[str, Any]] = field(default_factory=dict)
    # transformer name -> descriptive record
    transformers: Dict[str, Dict[str, Any]] = field(default_factory=dict)
    # bus name -> descriptive record
    buses: Dict[str, Dict[str, Any]] = field(default_factory=dict)

    ext_grid: Dict[str, Any] = field(default_factory=dict)

    def bus_name(self, idx: int) -> Optional[str]:
        for name, i in self.bus_idx.items():
            if i == idx:
                return name
        return None


# ---------------------------------------------------------------------------
# Builder
# ---------------------------------------------------------------------------


def build_substation() -> Tuple["pp.pandapowerNet", SubstationMeta]:
    """Build the 110/20 kV substation model.

    Returns the pandapower net in its nominal state (all breakers closed,
    no faults) plus a :class:`SubstationMeta` with the name -> index maps.
    """
    net = pp.create_empty_network(
        name="PowerShield OT -- 110/20 kV distribution substation (simulation)",
        f_hz=50.0,
        sn_mva=100.0,
    )
    meta = SubstationMeta()

    # -- buses ---------------------------------------------------------------
    def add_bus(name: str, vn_kv: float, bus_type: str, zone: str, desc: str) -> int:
        idx = pp.create_bus(net, vn_kv=vn_kv, name=name, type="b", zone=zone)
        meta.bus_idx[name] = idx
        meta.buses[name] = {
            "name": name,
            "vn_kv": float(vn_kv),
            "role": bus_type,
            "zone": zone,
            "description": desc,
        }
        return idx

    bb110 = add_bus("BB_110", 110.0, "busbar", "HV",
                    "110 kV incoming busbar (grid connection point)")
    bb20a = add_bus("BB_20", 20.0, "busbar", "MV",
                    "20 kV main busbar, section A (fed by T1)")
    bb20b = add_bus("BB_20B", 20.0, "busbar", "MV",
                    "20 kV main busbar, section B (fed by T2)")

    # -- external grid -------------------------------------------------------
    eg = pp.create_ext_grid(
        net,
        bus=bb110,
        vm_pu=EXT_GRID_VM_PU,
        va_degree=0.0,
        name="GRID_110",
        s_sc_max_mva=EXT_GRID_SK_MAX_MVA,
        s_sc_min_mva=EXT_GRID_SK_MIN_MVA,
        rx_max=EXT_GRID_RX,
        rx_min=EXT_GRID_RX,
    )
    for key, val in ZERO_SEQ_ASSUMPTIONS["ext_grid"].items():
        net.ext_grid.loc[eg, key] = val
    meta.ext_grid = {
        "name": "GRID_110",
        "bus": "BB_110",
        "vn_kv": 110.0,
        "vm_pu": EXT_GRID_VM_PU,
        "s_sc_max_mva": EXT_GRID_SK_MAX_MVA,
        "s_sc_min_mva": EXT_GRID_SK_MIN_MVA,
        "rx_max": EXT_GRID_RX,
    }

    # -- power transformers + their HV/LV breakers ---------------------------
    for spec in TRAFO_SPECS:
        lv_bus = meta.bus_idx[spec.lv_bus]
        t_idx = pp.create_transformer(
            net, hv_bus=bb110, lv_bus=lv_bus, std_type=STD_TRAFO, name=spec.name
        )
        meta.trafo_idx[spec.name] = t_idx

        # Zero-sequence data for unbalanced short-circuit calculations.
        tz = ZERO_SEQ_ASSUMPTIONS["trafo"]
        row = net.trafo.loc[t_idx]
        net.trafo.loc[t_idx, "vector_group"] = tz["vector_group"]
        net.trafo.loc[t_idx, "vk0_percent"] = float(row.vk_percent) * tz["vk0_factor"]
        net.trafo.loc[t_idx, "vkr0_percent"] = float(row.vkr_percent) * tz["vkr0_factor"]
        net.trafo.loc[t_idx, "mag0_percent"] = tz["mag0_percent"]
        net.trafo.loc[t_idx, "mag0_rx"] = tz["mag0_rx"]
        net.trafo.loc[t_idx, "si0_hv_partial"] = tz["si0_hv_partial"]

        hv_cb = _add_breaker(net, meta, spec.hv_breaker, bus=bb110, element=t_idx,
                             et="t", bus_name="BB_110",
                             desc=f"HV-side circuit breaker of transformer {spec.name}",
                             role="transformer_hv")
        lv_cb = _add_breaker(net, meta, spec.lv_breaker, bus=lv_bus, element=t_idx,
                             et="t", bus_name=spec.lv_bus,
                             desc=f"LV-side circuit breaker of transformer {spec.name}",
                             role="transformer_lv")

        meta.transformers[spec.name] = {
            "name": spec.name,
            "std_type": STD_TRAFO,
            "sn_mva": float(net.trafo.at[t_idx, "sn_mva"]),
            "vn_hv_kv": float(net.trafo.at[t_idx, "vn_hv_kv"]),
            "vn_lv_kv": float(net.trafo.at[t_idx, "vn_lv_kv"]),
            "vk_percent": float(net.trafo.at[t_idx, "vk_percent"]),
            "vkr_percent": float(net.trafo.at[t_idx, "vkr_percent"]),
            "hv_bus": "BB_110",
            "lv_bus": spec.lv_bus,
            "hv_breaker": hv_cb,
            "lv_breaker": lv_cb,
        }

    # -- bus coupler / bus-tie breaker between the two 20 kV sections --------
    _add_breaker(net, meta, "CB_TIE", bus=bb20a, element=bb20b, et="b",
                 bus_name="BB_20",
                 desc="20 kV bus coupler (bus-tie) between sections BB_20 and BB_20B",
                 role="bus_coupler", peer_bus="BB_20B")
    net.switch.at[meta.breaker_idx["CB_TIE"], "z_ohm"] = TIE_Z_OHM

    # -- outgoing MV feeders -------------------------------------------------
    for spec in FEEDER_SPECS:
        from_bus = meta.bus_idx[spec.section_bus]
        to_name = f"BUS_{spec.name}"
        to_bus = add_bus(to_name, 20.0, "feeder_end", "MV",
                         f"Remote end of feeder {spec.name} ({spec.description})")

        line = pp.create_line(
            net,
            from_bus=from_bus,
            to_bus=to_bus,
            length_km=spec.length_km,
            std_type=spec.std_type,
            name=f"L_{spec.name}",
        )
        meta.line_idx[spec.name] = line

        lz = (ZERO_SEQ_ASSUMPTIONS["line_ohl"] if spec.std_type == STD_OHL_MV
              else ZERO_SEQ_ASSUMPTIONS["line_cable"])
        net.line.loc[line, "r0_ohm_per_km"] = (
            float(net.line.at[line, "r_ohm_per_km"]) * lz["r0_factor"])
        net.line.loc[line, "x0_ohm_per_km"] = (
            float(net.line.at[line, "x_ohm_per_km"]) * lz["x0_factor"])
        net.line.loc[line, "c0_nf_per_km"] = (
            float(net.line.at[line, "c_nf_per_km"]) * lz["c0_factor"])
        net.line.loc[line, "endtemp_degree"] = 250.0

        # Feeder circuit breaker: a line switch on the busbar side.
        _add_breaker(net, meta, spec.breaker, bus=from_bus, element=line, et="l",
                     bus_name=spec.section_bus,
                     desc=f"Feeder {spec.name} circuit breaker",
                     role="feeder", feeder=spec.name)

        load = pp.create_load(
            net, bus=to_bus, p_mw=spec.p_mw, q_mvar=spec.q_mvar,
            name=f"LOAD_{spec.name}",
        )
        meta.load_idx[spec.name] = load

        meta.feeders[spec.name] = {
            "name": spec.name,
            "breaker": spec.breaker,
            "from_bus": spec.section_bus,
            "to_bus": to_name,
            "line": f"L_{spec.name}",
            "std_type": spec.std_type,
            "length_km": spec.length_km,
            "max_i_ka": float(net.line.at[line, "max_i_ka"]),
            "r_ohm_per_km": float(net.line.at[line, "r_ohm_per_km"]),
            "x_ohm_per_km": float(net.line.at[line, "x_ohm_per_km"]),
            "load_mw": spec.p_mw,
            "load_mvar": spec.q_mvar,
            "description": spec.description,
        }

    return net, meta


def _add_breaker(
    net: "pp.pandapowerNet",
    meta: SubstationMeta,
    name: str,
    *,
    bus: int,
    element: int,
    et: str,
    bus_name: str,
    desc: str,
    role: str,
    feeder: Optional[str] = None,
    peer_bus: Optional[str] = None,
) -> str:
    """Create a pandapower switch of type ``"CB"`` and register its name."""
    idx = pp.create_switch(
        net, bus=bus, element=element, et=et, closed=True, type="CB", name=name
    )
    meta.breaker_idx[name] = idx
    meta.breakers[name] = {
        "name": name,
        "switch_index": int(idx),
        "switch_type": "CB",
        "bus": bus_name,
        "element_type": et,  # "l" line, "t" transformer, "b" bus-bus coupler
        "element_index": int(element),
        "role": role,
        "feeder": feeder,
        "peer_bus": peer_bus,
        "nominal_closed": True,
        "description": desc,
    }
    return name


# ---------------------------------------------------------------------------
# Helpers used by the service
# ---------------------------------------------------------------------------


def nominal_copy(net: "pp.pandapowerNet") -> "pp.pandapowerNet":
    """Deep copy of a net (used for reset and for clean short-circuit runs)."""
    return copy.deepcopy(net)


def describe_model(net: "pp.pandapowerNet", meta: SubstationMeta,
                   extra: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """Static description of the model, served by ``GET /model``."""
    out: Dict[str, Any] = {
        "name": str(net.name),
        "simulation_only": True,
        "disclaimer": (
            "Synthetic research model. Not derived from and never connected to "
            "any real electrical installation."
        ),
        "model_class": "quasi-static (balanced steady-state load flow)",
        "f_hz": float(net.f_hz),
        "pandapower_version": pp.__version__,
        "std_types": {
            "transformer": STD_TRAFO,
            "line_cable_mv": STD_CABLE_MV,
            "line_ohl_mv": STD_OHL_MV,
        },
        "ext_grid": meta.ext_grid,
        "buses": list(meta.buses.values()),
        "transformers": list(meta.transformers.values()),
        "breakers": list(meta.breakers.values()),
        "feeders": list(meta.feeders.values()),
        "zero_sequence_assumptions": ZERO_SEQ_ASSUMPTIONS,
        "bus_coupler_z_ohm": TIE_Z_OHM,
        "totals": {
            "n_buses": int(len(net.bus)),
            "n_breakers": int(len(meta.breaker_idx)),
            "n_feeders": int(len(meta.feeders)),
            "n_transformers": int(len(meta.trafo_idx)),
            "installed_trafo_mva": float(net.trafo.sn_mva.sum()),
            "connected_load_mw": float(net.load.p_mw.sum()),
            "connected_load_mvar": float(net.load.q_mvar.sum()),
        },
    }
    if extra:
        out.update(extra)
    return out
