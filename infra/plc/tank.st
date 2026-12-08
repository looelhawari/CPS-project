(* ===================================================================== *)
(* RETIRED — LEGACY REFERENCE ONLY (owner of retirement: WS5).            *)
(* The water-tank process is NOT the protected environment any more. It   *)
(* was replaced in place by the railway Signalling Equipment Controller   *)
(* (SEC) in the `plc` slot (10.10.3.20:8080); see RAILWAY_CONTRACT.md §2   *)
(* and docs/RAILWAY_SIMULATION_DESIGN.md. Kept only as implementation      *)
(* history of the earlier OT demonstrator; it is no longer on the live     *)
(* path once WS2 switches the plc image to the SEC runtime.                *)
(* ===================================================================== *)
(* infra/plc/tank.st — IEC 61131-3 Structured Text (owner: M1) *)
(* A simulated water tank with safe set-points. Hysteresis control, and a HARD
   clamp 0-100% so no attack can push the process out of range: even a malicious
   Modbus write of 9999 to the level register cannot represent above 100%. *)
PROGRAM main
    VAR
        level    : REAL := 50.0;        (* %, starts mid-tank *)
        inflow   : REAL := 2.0;         (* %/scan when pump on *)
        outflow  : REAL := 1.0;         (* %/scan constant demand *)
        pump     : BOOL AT %QX0.0;      (* coil 0 -> Modbus write *)
        hi_alarm : BOOL AT %QX0.1;      (* coil 1 *)
        level_hr : INT  AT %QW0;        (* holding reg 0, level*100 for the HMI *)
    END_VAR

    IF level < 40.0 THEN pump := TRUE;  END_IF;   (* hysteresis control *)
    IF level > 80.0 THEN pump := FALSE; END_IF;

    IF pump THEN
        level := level + inflow - outflow;
    ELSE
        level := level - outflow;
    END_IF;

    IF level > 100.0 THEN level := 100.0; END_IF; (* hard clamp: safe testing *)
    IF level <   0.0 THEN level :=   0.0; END_IF;

    hi_alarm := level > 90.0;
    level_hr := REAL_TO_INT(level * 100.0);
END_PROGRAM

CONFIGURATION Config0
    RESOURCE Res0 ON PLC
        TASK Main(INTERVAL := T#100ms, PRIORITY := 0);
        PROGRAM Inst0 WITH Main : main;
    END_RESOURCE
END_CONFIGURATION
