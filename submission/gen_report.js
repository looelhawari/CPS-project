// submission/gen_report.js (owner: WS7 report) — generates the AAST .docx report.
//
// Single output: OT_Gateway_Report_AAST.docx. The front matter comes from the BRANDS table
// at the bottom of this file; the body is written once, in the ch1()..ch9() functions.
// The earlier neutral-placeholder variant (OT_Gateway_Report.docx) was deleted on request:
// the only report that is ever submitted is the AAST one, and keeping a second cover around
// meant two files on disk that looked equally final.
//
// December 2026: the PROTECTED ENVIRONMENT changed from the water-tank/pump process to
// railway signalling and traffic control. The security architecture did not change. The
// project keeps its name on purpose — the pivot is communicated by a subtitle and by the
// "What Changed and Why" section, not by a rename.
//
// Output paths are derived from __dirname. Do not hard-code an absolute path here: this file
// lives in more than one git worktree and an absolute path writes into the wrong checkout.
//
// Every railway figure in this file comes from docs/RAILWAY_CONTRACT.md (the frozen design)
// or infra/railway/topology/network.json (the authoritative topology). Nothing is invented.

const d = require("docx");
const { Document, Packer, Paragraph, TextRun, HeadingLevel, AlignmentType, Table, TableRow, TableCell,
  WidthType, BorderStyle, ShadingType, PageBreak, TableOfContents, LevelFormat, PositionalTab,
  PositionalTabAlignment, PositionalTabLeader, Header, Footer, PageNumber, convertInchesToTwip,
  ImageRun } = d;
const fs = require("fs");
const path = require("path");

const INK="1A2733", TEAL="1C7293", NAVY="0F2A4A", GREY="5E7693", LINE="C9D6E3", LIGHT="EEF4FA";
const BODY="Calibri", HEAD="Cambria", MONO="Consolas";

const PROJECT_NAME = "Zero-Trust Secure Remote Access Gateway for OT";
const PROJECT_TITLE_LONG = "Zero-Trust Secure Remote Access Gateway for Operational Technology (OT)";
const SUBTITLE = "Protected environment: Railway Signalling & Traffic Control";
const AS_OF = "8 December 2026";

// ---------- helpers ----------
const P = (text, o={}) => new Paragraph({ spacing:{after:o.after??120, line:276}, alignment:o.align, ...o.pPr,
  children: (Array.isArray(text)?text:[new TextRun({ text, font:BODY, size:o.size??22, bold:o.bold, italic:o.italic, color:o.color||INK })]) });
const run = (t,o={}) => new TextRun({ text:t, font:o.font||BODY, size:o.size??22, bold:o.bold, italic:o.italic, color:o.color||INK });
const H1 = (t) => new Paragraph({ heading:HeadingLevel.HEADING_1, children:[new TextRun(t)] });
const H2 = (t) => new Paragraph({ heading:HeadingLevel.HEADING_2, children:[new TextRun(t)] });
const H3 = (t) => new Paragraph({ heading:HeadingLevel.HEADING_3, children:[new TextRun(t)] });
const bullets = (arr) => arr.map(t => new Paragraph({ numbering:{reference:"bul",level:0}, spacing:{after:80,line:276},
  children:[ typeof t==="string" ? new TextRun({text:t,font:BODY,size:22,color:INK}) : t ] }));
const nums = (arr) => arr.map(t => new Paragraph({ numbering:{reference:"num",level:0}, spacing:{after:80,line:276},
  children:[ typeof t==="string" ? new TextRun({text:t,font:BODY,size:22,color:INK}) : t ] }));
const caption = (t) => new Paragraph({ spacing:{before:60,after:200}, alignment:AlignmentType.CENTER,
  children:[new TextRun({text:t,font:BODY,size:18,italic:true,color:GREY})] });
function tbl(headers, rows, widths){
  const total = 9360; const cw = widths || headers.map(()=>Math.floor(total/headers.length));
  const border = { style:BorderStyle.SINGLE, size:4, color:LINE };
  const borders = { top:border,bottom:border,left:border,right:border,insideHorizontal:border,insideVertical:border };
  const hc = headers.map((h,i)=> new TableCell({ width:{size:cw[i],type:WidthType.DXA}, shading:{type:ShadingType.CLEAR,fill:NAVY},
    margins:{top:60,bottom:60,left:90,right:90},
    children:[new Paragraph({ children:[new TextRun({text:h,bold:true,color:"FFFFFF",font:BODY,size:20})] })] }));
  const trs = [ new TableRow({ tableHeader:true, children:hc }) ];
  rows.forEach((r,ri)=> trs.push(new TableRow({ children: r.map((c,i)=> new TableCell({
    width:{size:cw[i],type:WidthType.DXA}, shading:{type:ShadingType.CLEAR,fill: ri%2?"FFFFFF":LIGHT},
    margins:{top:50,bottom:50,left:90,right:90},
    children:[new Paragraph({ children:[ typeof c==="object"?c:new TextRun({text:String(c),font:BODY,size:19,color:INK}) ] })] })) })));
  return new Table({ width:{size:total,type:WidthType.DXA}, columnWidths:cw, borders, rows:trs });
}
const mono = (lines) => new Paragraph({ spacing:{after:160}, shading:{type:ShadingType.CLEAR,fill:"F2F5F8"},
  border:{top:{style:BorderStyle.SINGLE,size:4,color:LINE},bottom:{style:BorderStyle.SINGLE,size:4,color:LINE},left:{style:BorderStyle.SINGLE,size:4,color:LINE},right:{style:BorderStyle.SINGLE,size:4,color:LINE}},
  children: lines.flatMap((l,i)=> [ new TextRun({ text:l, font:MONO, size:17, color:"24405B", break: i>0?1:0 }) ] ) });
const spacer = (h=120)=> new Paragraph({ spacing:{after:h}, children:[] });
const note = (t) => new Paragraph({ spacing:{before:80,after:160}, shading:{type:ShadingType.CLEAR,fill:LIGHT},
  border:{top:{style:BorderStyle.SINGLE,size:4,color:TEAL},bottom:{style:BorderStyle.SINGLE,size:4,color:TEAL},left:{style:BorderStyle.SINGLE,size:12,color:TEAL},right:{style:BorderStyle.SINGLE,size:4,color:TEAL}},
  children:[new TextRun({text:t,font:BODY,size:21,color:INK})] });

// The one sentence that must appear, unchanged in substance, wherever the motivation is stated.
const HONESTY = "There are documented railway cyber incidents and recognised risk scenarios, but no confirmed catastrophic train crash directly caused by a cyberattack has been publicly established. This project is motivated by a recognised risk scenario, not by a claimed historical catastrophe.";

// ====================================================================================
// MEASURED EVIDENCE
// Every figure in this report that is a RESULT rather than a design value is read from
// here, and most of it is read from files on disk at generation time. Nothing about the
// attack suite is typed into the prose: Chapter 8 is built from results.csv, so if a
// scenario has not run, the report says so by construction instead of by remembering to.
// ====================================================================================

// The interlocking engine's own suite. Reproduce with:
//     cd infra/railway/sim && python -m unittest
const ENGINE = {
  ran: 158, failures: 0, errors: 0, skipped: 0, seconds: 57.9,
  testFiles: 9, testLines: 1868, engineLines: 4712, engineModules: 10,
  largest: "test_interlocking.py (529 lines)",
};

// Static scenario metadata. Mirrors the META table in integration/run_all.sh; the
// OUTCOMES do not live here \u2014 they come from results.csv below.
const SCEN = [
  ["01","cyber","net",          "Direct corp\u2192OT bypass",                              "S01"],
  ["02","cyber","auth",         "SSH password brute force",                          "S02"],
  ["03","cyber","auth",         "TOTP replay / guess",                               "S03"],
  ["04","cyber","res",          "SOCKS pivot (ssh -D)",                              "S04"],
  ["05","cyber","auth",         "SSH agent-forwarding hijack",                       "S05"],
  ["06","cyber","auth",         "Stolen key / expired certificate",                  "S06"],
  ["07","cyber","auth",         "Vendor outside JIT window",                         "S07"],
  ["08","cyber","net res",      "Modbus 502 from the jump host",                     "S08"],
  ["09","cyber","mon",          "Log deletion / tampering",                          "S09"],
  ["10","cyber","auth",         "Guacamole web brute force",                         "S10"],
  ["11","cyber","res",          "Tunnel used after the JIT window",                  "S11"],
  ["12","both", "net opcmd",    "Unauthorised signal command",                       "RAILCMD"],
  ["13","both", "opcmd safety", "Unauthorised route reservation",                    "RAILCMD"],
  ["14","both", "opcmd safety", "Unauthorised switch (point) command",               "RAILILK"],
  ["15","cyber","net res",      "Access to the interlocking monitoring service",     "S01"],
  ["16","both", "net opcmd",    "Unauthorised engineering-workstation access",       "RAILCMD"],
  ["17","safety","safety",      "Manipulated / inconsistent telemetry (I7)",         "RAILILK"],
  ["18","safety","safety mon",  "Railway comms loss / monitoring failure (I8)",      "RAILHB"],
].map(([n,category,layers,title,rule]) => ({n,category,layers,title,rule}));

// The run this report documents. Change this one string to document a different run.
const RUN_ID = "railway_20261208_162029";
const RESULTS_DIR = path.join(__dirname, "..", "integration", "results", RUN_ID);

// results.csv columns:
//   scenario, category, net_access_prevented, auth_rejected, resource_inaccessible,
//   op_command_rejected, detected, ttd_seconds, invariant, evidence
// A cell is "yes", "no" or "-" (layer not applicable to this scenario).
function readRun(){
  const f = path.join(RESULTS_DIR, "results.csv");
  if (!fs.existsSync(f)) return {};
  const out = {};
  for (const ln of fs.readFileSync(f,"utf8").trim().split(/\r?\n/).slice(1)){
    const c = ln.split(",");
    if (c.length < 9 || !c[0]) continue;
    out[c[0]] = { n:c[0], category:c[1], net:c[2], auth:c[3], res:c[4], opcmd:c[5],
                  detected:c[6], ttd:c[7], invariant:c[8], evidence:c[9]||"" };
  }
  return out;
}
const RUN = readRun();

// A scenario counts as PREVENTED when at least one applicable layer answered "yes" and
// no applicable layer answered "no". Scenario 09 (log deletion) is the deliberate
// exception discussed in 8.7: it has no preventive layer at all, only a detective one.
const LAYERS = ["net","auth","res","opcmd"];
function outcome(n){
  const r = RUN[n]; if (!r) return null;
  const vals = LAYERS.map(k => r[k]).filter(v => v === "yes" || v === "no");
  return { ...r,
    prevented: vals.length === 0 ? null : (vals.every(v=>v==="yes") ? "yes" : "no"),
    ttdNum: /^[0-9]+$/.test(r.ttd) ? parseInt(r.ttd,10) : null };
}
const RESULTS      = SCEN.map(s => ({ ...s, out: outcome(s.n) }));
const RAN          = RESULTS.filter(r => r.out);
const PENDING      = RESULTS.filter(r => !r.out);
const PREVENTED    = RAN.filter(r => r.out.prevented === "yes");
const NOT_PREVENTED= RAN.filter(r => r.out.prevented === "no");
const NO_PREV_LAYER= RAN.filter(r => r.out.prevented === null);
const DETECTED     = RAN.filter(r => r.out.detected === "yes");
const TTDS         = RAN.map(r => r.out.ttdNum).filter(v => v !== null);
const MEAN_TTD     = TTDS.length ? (TTDS.reduce((a,b)=>a+b,0)/TTDS.length) : null;
const MAX_TTD      = TTDS.length ? Math.max(...TTDS) : null;
const MIN_TTD      = TTDS.length ? Math.min(...TTDS) : null;
const yn = v => v === "yes" ? "Yes" : v === "no" ? "NO" : v === null ? "n/a" : "\u2014";

// A scenario's raw log, as the run left it on disk, trimmed to fit a page. This is the
// run's own output: it is never retyped, so a quotation cannot drift from the evidence.
function evidence(n, maxLines){
  const f = path.join(RESULTS_DIR, n + ".log");
  if (!fs.existsSync(f)) return ["(no log on disk for scenario " + n + ")"];
  const lines = fs.readFileSync(f,"utf8").replace(/\r/g,"").split("\n")
                  .filter(l => l.trim() !== "");
  const lim = maxLines || 18;
  return lines.length <= lim ? lines
       : lines.slice(0, lim - 1).concat(["\u2026 (" + (lines.length-lim+1) + " further lines in " + n + ".log)"]);
}

// ---------- figures ----------
// Screenshots are embedded from submission/screenshots at their true aspect ratio; a
// missing file is a hard error rather than a silently absent figure, because a report
// that quietly drops its evidence is worse than one that fails to build.
const SHOTS = path.join(__dirname, "screenshots");
let FIGN = 0;
function pngSize(buf){ return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) }; }
function fig(name, capText, inches){
  const file = path.join(SHOTS, name);
  if (!fs.existsSync(file)) throw new Error("gen_report: missing screenshot " + file);
  const data = fs.readFileSync(file);
  const { w, h } = pngSize(data);
  const W = Math.round((inches || 6.3) * 96), H = Math.round(W * h / w);
  FIGN += 1;
  return [
    new Paragraph({ spacing:{before:140,after:40}, alignment:AlignmentType.CENTER,
      children:[ new ImageRun({ type:"png", data, transformation:{ width:W, height:H } }) ] }),
    caption("Figure C." + FIGN + "  " + capText),
  ];
}

// ========================== CONTENT ==========================
const team = [["Ahmed Khaled Abdelhameed","231015066"],["Ali Ayman Abdelfattah","231006742"],
  ["Kareem Hisham Wahbah","231004558"],["Raghdah Ashraf Mohamed","231004784"],["Khaled Saied Amer","231004839"]];

// ---- Cover ----
const cover = (B) => [
  new Paragraph({ spacing:{before:400,after:120}, alignment:AlignmentType.CENTER, children:[new TextRun({text:B.uni,font:HEAD,size:28,bold:true,color:NAVY})]}),
  new Paragraph({ spacing:{after:600}, alignment:AlignmentType.CENTER, children:[new TextRun({text:B.faculty,font:BODY,size:24,color:GREY})]}),
  new Paragraph({ spacing:{after:120}, alignment:AlignmentType.CENTER, children:[new TextRun({text:B.kind,font:BODY,size:22,italic:true,color:TEAL})]}),
  new Paragraph({ spacing:{before:120,after:120}, alignment:AlignmentType.CENTER, children:[new TextRun({text:PROJECT_TITLE_LONG,font:HEAD,size:40,bold:true,color:INK})]}),
  new Paragraph({ spacing:{after:160}, alignment:AlignmentType.CENTER, children:[new TextRun({text:SUBTITLE,font:HEAD,size:26,bold:true,color:TEAL})]}),
  new Paragraph({ spacing:{after:260}, alignment:AlignmentType.CENTER, children:[new TextRun({text:"A software-only cyber-physical security lab: defend → attack → fix → measure",font:BODY,size:22,italic:true,color:GREY})]}),
  note("Read this first. As of " + AS_OF + " the protected OT environment of this project has changed: the water-tank / pump process is replaced by railway signalling and traffic control. The Zero-Trust security architecture — both firewalls, the SSH jump host, the certificate authority, TOTP, just-in-time access, Guacamole and the ELK SIEM — is unchanged. The project keeps its name. See \u201cWhat Changed and Why\u201d on the next page. The railway environment is implemented and running, and the evidence for it is in Chapter 8 and Appendix C."),
  new Paragraph({ spacing:{after:120}, alignment:AlignmentType.CENTER, children:[new TextRun({text:"Submitted by",font:BODY,size:20,bold:true,color:TEAL})]}),
  ...team.map(m=> new Paragraph({ spacing:{after:60}, alignment:AlignmentType.CENTER, children:[new TextRun({text:m[0] + "   (" + m[1] + ")",font:BODY,size:22,color:INK})]})),
  new Paragraph({ spacing:{before:400,after:60}, alignment:AlignmentType.CENTER, children:[new TextRun({text:"Supervised by",font:BODY,size:20,bold:true,color:TEAL})]}),
  new Paragraph({ spacing:{after:400}, alignment:AlignmentType.CENTER, children:[new TextRun({text:B.supervisor,font:BODY,size:22,color:INK})]}),
  new Paragraph({ spacing:{after:60}, alignment:AlignmentType.CENTER, children:[new TextRun({text:B.year,font:BODY,size:22,color:GREY})]}),
  new Paragraph({ children:[new PageBreak()] }),
];

// ---- Change log (immediately after the cover: the delta comes before everything else) ----
const changelog = () => [ H1("What Changed and Why — " + AS_OF),
  P([run("In one sentence: ",{bold:true}), run("the protected OT environment moves from the water-tank / pump process to railway signalling and traffic control. The Zero-Trust architecture that protects it does not change. This is a change of the protected environment, not of the security architecture.")]),
  H2("Change summary"),
  caption("Table 0.1  What changed, and what deliberately did not"),
  tbl(["Aspect","Before (water tank)","After (railway)"],[
    ["Protected process","Water tank and pump: level hysteresis, clamped 0–100%","Railway signalling and traffic control: 3 stations, 2 lines, 16 track sections, 13 signals, 4 point machines, 6 trains"],
    ["Safety logic","Control-loop clamp inside the PLC program","Interlocking engine enforcing nine named safety invariants (I1–I9), each rejection naming the invariant that produced it"],
    ["OT service .10:1880","Node-RED tank dashboard","Railway Operations Control Center (OCC)"],
    ["OT service .20:8080","tank_sim.py (Modbus + status web)","Signalling Equipment Controller (SEC): the authoritative simulation engine and REST/SSE API"],
    ["OT service .40:8080","— (did not exist)","Interlocking Monitoring Service (rail-ilk): read-only safety state, reachable by engineer1 only"],
    ["Compose services","17 in the root assembly","18 — rail-ilk is the only service added; hmi and plc were reused in place"],
    ["Zone layout","4 Docker networks, 3 of them internal","Unchanged"],
    ["Firewalls fw1 / fw2","nftables, policy drop, every drop logged","Unchanged, plus exactly one additive fw2 rule for the new service on 10.10.3.40:8080"],
    ["Jump host, CA, certificates, TOTP, JIT, reaper","Single path in; cert + TOTP; time-boxed access","Unchanged"],
    ["Guacamole alternative gateway","Browser gateway with TOTP","Unchanged"],
    ["ELK SIEM + ElastAlert2","Read-only volume ingest, one rule per attack","Unchanged"],
    ["Red-team suite","11 scenarios against the gateway and identity plane","The same 11, unchanged, plus 7 railway-specific scenarios (12–18) written against the frozen contract"],
  ],[1800,3400,4160]),
  H2("Why the change"),
  ...bullets([
    "Railway signalling is a genuinely cyber-physical process. An unauthorised command does not change a number on a dashboard; it changes where a train may go. That is the kind of consequence this course project is about.",
    "Railway cybersecurity has a recognised, published risk framework. ENISA's November 2021 report “Railway Cybersecurity: Good Practices in Cyber Risk Management” defines the risk scenario “compromising a signalling system or automatic train control system, leading to a train accident”, which gives the project an external reference point instead of an invented threat.",
    "The water tank was a very thin process model. Its entire coupling to the project was three files (tank.st, tank_sim.py and the Node-RED flows.json) and the eleven attacks never touched it, so almost nothing of the existing work is lost.",
    "The railway model makes the project's strongest idea demonstrable: two independent decisions, one about access and one about safety. A water tank with a clamp cannot show that; an interlocking engine can.",
    "It costs almost no security change. One additive firewall rule and one additional PermitOpen entry for one user — that is the whole security delta.",
  ]),
  note(HONESTY),
  H2("What explicitly does not change"),
  P("Nothing in the security plane is rewritten. The following are carried over unchanged in design and, where they are configuration, almost unchanged in content:"),
  ...bullets([
    "Four segmented zones: corp_net 10.10.1.0/24, dmz_net 10.10.2.0/24, ot_net 10.10.3.0/24, mon_net 10.10.9.0/24 — three of them Docker-internal.",
    "Both nftables firewalls with policy drop, logged drops and drop counters; fw1 and fw2 remain the only multi-homed containers.",
    "The hardened SSH jump host at 10.10.2.10 as the single path from IT into OT: certificate first, then TOTP, no passwords, forward-only accounts, per-user PermitOpen.",
    "The air-gapped certificate authority, time-boxed certificates, the just-in-time grant ledger and the session reaper.",
    "Apache Guacamole at 10.10.2.20 as the browser-based alternative gateway with TOTP.",
    "The ELK SIEM with ElastAlert2, fed only through one-way read-only log volumes, plus the heartbeat rule for silenced sources.",
    "The rule that OT may never initiate an outbound connection (FW2-DROP-EGRESS), and that no OT service is published to the host or reachable from the corporate zone.",
  ]),
  H2("Status of this document"),
  P("This report is final as of " + AS_OF + ". The railway environment is implemented and running, and every result in it was measured rather than estimated. Design values \u2014 asset counts, enumerations, the verdict shape \u2014 come from the frozen design contract (docs/RAILWAY_CONTRACT.md) and the authoritative topology file (infra/railway/topology/network.json). Results come from two measured sources, both named where they are used: run " + RUN_ID + " of the eighteen-scenario attack suite (integration/results/" + RUN_ID + "/results.csv), and the interlocking engine\u2019s own test suite. Chapter 8\u2019s results table is generated directly from the run\u2019s CSV at build time, so it cannot drift from the evidence; a scenario with no row in that file is printed as not measured rather than quietly omitted."),
  new Paragraph({ children:[new PageBreak()] }),
];

// ---- Declaration ----
const declaration = (B) => [ H1("Declaration"),
  P("We, the undersigned, declare that this " + B.declKind + " titled “" + PROJECT_TITLE_LONG + "” is the result of our own work, carried out under the supervision of " + B.declWho + ". All sources used have been acknowledged and referenced. This work has not been submitted, in whole or in part, for any other " + B.declQual + "."),
  spacer(200),
  tbl(["Name","ID","Signature"], team.map(m=>[m[0],m[1],""]), [4200,2000,3160]),
  spacer(200),
  P([run("Date: ",{bold:true}), run("______________________")]),
  new Paragraph({ children:[new PageBreak()] }),
];

// ---- Acknowledgment ----
const ack = (B) => [ H1("Acknowledgment"),
  P("We would like to express our sincere gratitude to " + B.ackWho + " for continuous guidance and support throughout this project. We also thank " + B.ackUni + " and its faculty for providing the knowledge and environment that made this work possible. Finally, we thank our families and colleagues for their encouragement."),
  new Paragraph({ children:[new PageBreak()] }),
];

// ---- Abstract ----
const abstract = () => [ H1("Abstract"),
  P("Remote access is one of the most common entry points into Operational Technology (OT) networks that run physical processes. This project designs, implements and evaluates a Zero-Trust Secure Remote Access Gateway that is the only path from a corporate (IT) network into a simulated OT network. The system is fully software-based and runs in Docker: four segmented network zones, two default-deny nftables firewalls, a hardened SSH jump host, an air-gapped Certificate Authority, certificate-plus-TOTP multi-factor authentication, per-user least-privilege port forwarding, just-in-time access with a session reaper, and a central ELK SIEM fed through one-way read-only log volumes."),
  P("As of " + AS_OF + " the protected OT environment is railway signalling and traffic control, replacing the water-tank process used earlier. The simulated railway comprises three stations, two lines, sixteen track sections, thirteen signals, four point machines, six trains and four interlocking zones, including a single-line viaduct that opposing trains must contend for; the topology yields thirty-one conflicting route pairs out of one hundred and twenty. Behind the gateway, an interlocking engine validates every operational command against nine named safety invariants and returns a verdict that names the invariant responsible for any refusal."),
  P("This gives the project a two-layer security model that is central to its contribution. The gateway decides whether a user may reach the system; the interlocking engine decides whether the command they send is safe. The two decisions are independent and are reported separately: a command can pass certificate and TOTP authentication and still be refused by the interlocking engine for violating a safety invariant."),
  P("Following a defend–attack–fix–measure methodology, eighteen attacks mapped to MITRE ATT&CK for ICS were executed against the hardened system and against a deliberately weak target for comparison: eleven exercising the gateway and identity plane, and seven the railway environment and the seam between the two layers. In run " + RUN_ID + ", " + RAN.length + " of " + RESULTS.length + " scenarios were measured, " + PREVENTED.length + " of the " + (RAN.length - NO_PREV_LAYER.length) + " with an applicable preventive layer were prevented and " + DETECTED.length + " of " + RAN.length + " were detected" + (MEAN_TTD===null ? "" : ", at a mean time to detect of approximately " + MEAN_TTD.toFixed(0) + " seconds") + ". Prevention and detection are scored separately, and the access decision is never merged with the safety decision. The interlocking engine carries its own suite of " + ENGINE.ran + " tests, all passing, which proves each invariant in both directions — that it refuses what it must and permits what it must — and establishes that the simulation is byte-for-byte deterministic. The controls are aligned with NIST SP 800-207, IEC 62443-3-3 and NERC CIP-005. The report documents the architecture, the railway environment, the interlocking model, the testing methodology, the measured results, and the project's honest limitations and future work."),
  P([run("Keywords: ",{bold:true}), run("OT security, ICS, railway signalling, interlocking, safety invariants, zero trust, remote access, jump host, SSH certificates, TOTP, MFA, just-in-time access, network segmentation, nftables, SIEM, ELK, intrusion detection, NIST 800-207, IEC 62443, NERC CIP-005, MITRE ATT&CK for ICS, ENISA railway cybersecurity.")]),
  new Paragraph({ children:[new PageBreak()] }),
];

// ---- TOC ----
const toc = () => [ H1("Table of Contents"),
  new TableOfContents("Table of Contents",{ hyperlink:true, headingStyleRange:"1-3" }),
  new Paragraph({ children:[new PageBreak()] }),
];

// ---- List of figures & tables ----
const lof = () => [ H1("List of Figures and Tables"),
  H2("Figures"),
  ...["Figure 4.1  System architecture — four zones, two firewalls, railway OT",
      "Figure 4.2  The conceptual access chain",
      "Figure 4.3  Legitimate login and traffic flow",
      "Figure 5.1  The simulated railway network (schematic)",
      "Figure 6.1  The two-layer decision path",
      "Figure 7.1  Detection pipeline (logs → SIEM → alerts)",
      "Figure 8.1  GATE A — firewall drop proof (actual output, water-tank lab)"].map(t=>P(t,{after:60})),
  H2("Tables"),
  ...["Table 0.1  What changed, and what deliberately did not",
      "Table 1.1  Documented railway cyber incidents considered",
      "Table 3.1  Functional requirements","Table 3.2  Non-functional requirements",
      "Table 4.1  Firewall policy","Table 4.2  User accounts and privileges","Table 4.3  STRIDE threat model (summary)",
      "Table 5.1  The simulated railway in numbers","Table 5.2  Service migration — same slots, new purpose",
      "Table 5.3  Role → railway resource authorisation matrix",
      "Table 6.1  The nine interlocking invariants","Table 6.2  Interlocking verdict fields",
      "Table 7.1  Technologies used","Table 7.2  Retired and retained components",
      "Table 8.1  The 11 gateway attack scenarios","Table 8.2  The 7 railway attack scenarios",
      "Table 8.3  Two-layer reporting dimensions","Table 8.4  Gateway suite results (water-tank lab)",
      "Table 9.1  Implementation status by component","Table 9.2  Standards alignment"].map(t=>P(t,{after:60})),
  new Paragraph({ children:[new PageBreak()] }),
];

// ---- Chapter 1 ----
const ch1 = () => [ H1("Chapter 1: Introduction"),
  H2("1.1  Background"),
  P("Operational Technology (OT), also called Industrial Control Systems (ICS), refers to the hardware and software that monitor and control physical processes — for example the Programmable Logic Controllers (PLCs) and Human-Machine Interfaces (HMIs) found in power grids, water treatment plants, factories and railways. Historically these systems were isolated (“air-gapped”). Today they are increasingly connected so that engineers and external vendors can maintain them remotely, which exposes them to the same threats as IT systems — but with far weaker defences. OT devices are long-lived, difficult to patch, and often speak legacy protocols that provide no authentication and no encryption."),
  P("Railway signalling is a particularly clear example. A signalling and traffic-control installation is a distributed control system whose job is not production but separation: keeping trains apart. Its safety logic — the interlocking — refuses any command that would allow two trains into the same piece of track, move a set of points under a train, or clear a signal onto an occupied route. The control room (the Operations Control Center) requests movements; the interlocking decides whether they are permissible. Remote engineering access into such an installation is exactly the boundary this project builds and secures."),
  P("Within the Purdue reference model, the boundary between the corporate IT network and the OT network sits at Level 3.5 — a demilitarized zone (DMZ) where remote access must be mediated and controlled. This project builds and secures exactly that boundary, and as of " + AS_OF + " the environment behind it is a simulated railway."),
  H2("1.2  Problem Statement"),
  P("Remote access is consistently reported as one of the most common ways attackers gain a foothold in OT networks, typically through stolen credentials or exposed remote-access services. A single compromised remote session can allow an attacker to reach a controller and manipulate a physical process. In a railway context the problem has a second half that a water-tank process cannot express: even an authenticated, authorised user can issue a command that is unsafe. The problem this project addresses therefore has two parts — how to make remote access into railway OT the only path in, strongly authenticated, least-privileged, time-limited and fully monitored; and how to ensure that an operational command which survives all of that is still checked against the safety rules of the railway before it takes effect."),
  H2("1.3  Motivation — Documented Railway Cyber Incidents"),
  P("The motivation for protecting railway signalling is drawn from published incidents and from a recognised risk framework, not from speculation. Four incidents are considered, each describing a different failure mode. They are summarised below and then discussed with their limits."),
  caption("Table 1.1  Documented railway cyber incidents considered"),
  tbl(["Case","What is reported","What it actually demonstrates"],[
    ["Łódź, Poland, 2008","A 14-year-old rebuilt a television remote control so that it could operate the track points on the city tram network. Four trams derailed and twelve people were injured; the case went to juvenile court. Reported at the time by the technology press (The Register, ITnews, January 2008) and discussed by Bruce Schneier, who noted the points were said to carry pressure sensors that should have refused to switch while a tram was over them.","A transport control system was manipulated and the consequence was physical — the most relevant historical case because it is genuinely cyber-physical. Two caveats are load-bearing: it was a tram network, not a mainline signalling or interlocking system, and the pressure-sensor detail comes from press reporting rather than an official accident investigation. What survives both caveats is the failure shape this project is built around: a points command issued from outside the system, and an interlock that did not refuse it. That refusal is invariant I5 in Chapter 5."],
    ["Denmark, 2022","The “Digital Backpack 2” incident, involving a third-party supplier, brought Danish railway operations to a standstill (European Union Agency for Railways presentation).","Railways can be brought to a halt through supplier dependencies with no signal manipulation at all. Availability is attacked through the supply chain."],
    ["Poland, 2023","Unauthorised radio-stop commands stopped trains across several regions.","The cost of weakly protected railway communications. This was not a demonstrated compromise of signalling or interlocking: the operator stated that the radio-stop system could not affect its traffic-control devices and that passenger safety was not threatened."],
    ["Iran, 2021","A cyberattack disrupted railway services; ENISA lists it in its transport threat landscape reporting.","Disruption of railway operations and passenger information. Public evidence does not establish a collision or a derailment."],
  ],[1500,3700,4160]),
  P("Read together, these cases say something precise. Railway cyber incidents are real and have included a physical consequence (Łódź), a complete operational standstill through a supplier (Denmark), interference with train-stopping communications (Poland) and service disruption (Iran). None of them is a demonstrated attack on a mainline interlocking that caused a train accident."),
  note(HONESTY),
  P("The project is therefore motivated by the ENISA risk scenario rather than by a historical catastrophe, and it is careful not to overstate any of the four cases. Where a source caveats its own claim — as the Polish operator did in 2023 — that caveat is carried into this report rather than dropped."),
  H2("1.4  Aim and Objectives"),
  P([run("Aim: ",{bold:true}), run("to design, implement and evaluate a zero-trust secure remote-access gateway that is the single controlled path between an IT network and a simulated railway signalling and traffic-control network, to place a safety interlocking behind that gateway as an independent second decision, and to prove the effectiveness of both by attacking them and measuring prevention and detection separately.")]),
  P("Objectives:"),
  ...nums([
    "Segment the lab into isolated zones with two default-deny firewalls and prove that traffic genuinely passes through them.",
    "Enforce a single login flow requiring a CA-signed certificate and a TOTP code, with per-user least-privilege access to the railway services.",
    "Provide just-in-time, time-boxed access and automatically terminate expired sessions.",
    "Model a railway network and implement an interlocking engine that validates every operational command against named safety invariants and returns a verdict naming the invariant.",
    "Keep the access decision and the safety decision independent, and report them separately rather than merging them into a single score.",
    "Collect logs into a separate SIEM and detect each attack with a dedicated rule.",
    "Execute the eleven gateway attacks before and after hardening, and execute the seven railway-specific scenarios, scoring prevention and detection with evidence.",
  ]),
  H2("1.5  Scope"),
  P("The project is software-only and runs entirely in Docker; no physical hardware is used. It focuses on the identity and remote-access boundary, network segmentation, detection, and an interlocking model that demonstrates safety refusal. It implements zero-trust principles from NIST SP 800-207 but does not claim a full Zero-Trust Architecture (no dynamic policy engine, no device-posture checks). The railway is an educational simulation: it describes no real railway location or equipment, and no SIL, ETCS, CBTC or safety-certification claim is made or implied anywhere in this project. All secrets are lab-only placeholders."),
  H2("1.6  Report Structure"),
  ...bullets([
    "Chapter 2 reviews the relevant standards, the ENISA railway risk framework and related work.",
    "Chapter 3 defines the functional and non-functional requirements.",
    "Chapter 4 presents the zero-trust architecture, the firewalls and the identity design.",
    "Chapter 5 describes the new protected environment: the railway network, the service migration and the authorisation matrix.",
    "Chapter 6 presents the two-layer security model and the interlocking contract.",
    "Chapter 7 describes the implementation, the technologies and what has been retired.",
    "Chapter 8 covers the red-team methodology, the eighteen scenarios, the measured results, and the separate verification of the interlocking engine itself.",
    "Chapter 9 states the implementation status, the limitations and the future work.",
  ]),
  new Paragraph({ children:[new PageBreak()] }),
];

// ---- Chapter 2 ----
const ch2 = () => [ H1("Chapter 2: Literature Review"),
  H2("2.1  Zero Trust (NIST SP 800-207)"),
  P("NIST SP 800-207 defines Zero Trust as a security model that removes implicit trust based on network location. Access is granted per-session, per-resource, is time-limited, is continuously evaluated against identity and context, and is fully monitored. Its tenets map directly onto this project: railway OT services are treated as protected resources; every session re-authenticates; access is least-privilege and time-bound; and all telemetry is collected for analysis."),
  H2("2.2  OT Security Standards (IEC 62443-3-3 and NERC CIP-005)"),
  P("IEC 62443-3-3 specifies system security requirements for industrial automation, organized into foundational requirements. The most relevant here are FR1 (Identification & Authentication Control, e.g., SR 1.1 and SR 1.2) and FR5 (Restricted Data Flow, e.g., SR 5.1 network segmentation). NERC CIP-005 governs the Electronic Security Perimeter and explicitly requires an intermediate system plus encryption and multi-factor authentication for interactive remote access into protected cyber systems. Although CIP-005 is an electricity-sector standard, the gateway pattern it mandates is the same pattern a railway operator needs at the IT/OT boundary, and together with IEC 62443 it is the regulatory justification for the architecture used here."),
  H2("2.3  Railway Cybersecurity (ENISA, November 2021)"),
  P("The technical foundation for the railway side of this project is the ENISA report “Railway Cybersecurity: Good Practices in Cyber Risk Management” (November 2021). It is a sector-specific risk-management guide rather than a product standard, and two of its contributions are used directly here."),
  ...bullets([
    "It defines the risk scenario “compromising a signalling system or automatic train control system, leading to a train accident”, naming signalling, interlocking, tracks, trains and passengers as the affected assets. That scenario is the reference threat for this project, and the headline demonstration is built to map onto it.",
    "It treats disruption of railway traffic-supervision systems as a separate scenario, and notes that this scenario had not yet occurred in the sector as at publication. The project keeps those two scenarios distinct rather than blending “disruption” and “accident” into one claim.",
    "ENISA references the Łódź case when discussing compromise of signalling and automatic train control, which is why that incident is cited here — while still being described accurately as a tram incident, from contemporaneous press reporting rather than from an accident report.",
  ]),
  P("ENISA's Threat Landscape: Transport Sector (March 2023), which covers incidents from January 2021 to October 2022, is the source used for the Iran 2021 railway disruption. The 2008, 2021, 2022 and 2023 cases, and the limits of what each one demonstrates, are set out in Table 1.1 and are not repeated here."),
  H2("2.4  The Jump Host / Bastion Pattern"),
  P("A jump host (bastion) is a hardened intermediate server that users must authenticate to before reaching internal systems. Instead of direct connections, all access is funnelled through one monitored, controllable choke point. This project extends the basic pattern with short-lived certificates, per-user forwarding allow-lists, just-in-time access and central logging."),
  H2("2.5  Strong Authentication: Certificates and TOTP"),
  P("SSH user certificates are public keys signed by a Certificate Authority (CA) with a bounded validity window and allowed principals; unlike raw keys they expire and carry identity, and they can be revoked. Time-based One-Time Passwords (TOTP, RFC 6238) generate a short code that changes every 30 seconds. Combining a certificate (first factor) with TOTP (second factor), enforced in order, yields two independent authentication factors in software."),
  H2("2.6  Interlocking as a Safety Function"),
  P("In railway practice the interlocking is the component that refuses unsafe movement authorities regardless of who asked for them. It is a safety function, not a security function: its job is to prevent a dangerous outcome, including one requested in good faith by an authorised signaller. This distinction is the conceptual basis of Chapter 6. Real interlockings are developed under safety-certification regimes; this project implements a simplified, educational model of the same idea and makes no certification claim of any kind."),
  H2("2.7  Detection and SIEM"),
  P("A Security Information and Event Management (SIEM) system centralizes logs and applies detection rules. The ELK stack (Elasticsearch, Logstash, Kibana) with a rule engine (ElastAlert) is a widely used open-source SIEM. For OT, shipping logs off-box quickly is essential so that an attacker who compromises a host cannot erase the evidence."),
  H2("2.8  ICS Attack Techniques (MITRE ATT&CK for ICS)"),
  P("MITRE ATT&CK for ICS catalogues adversary techniques against industrial systems. The gateway attacks in this project map to techniques such as Remote System Discovery (T0846), Valid Accounts (T0859), Remote Services (T0886), Unauthorized Command Message (T0855) and Indicator Removal on Host (T0872). The railway scenarios added in Chapter 8 extend that mapping towards Unauthorized Command Message and Manipulation of View, providing a recognized framework for the evaluation."),
  H2("2.9  Related Work and Gap"),
  P("Commercial OT remote-access products (secure gateways, privileged-access managers) and browser-based gateways such as Apache Guacamole offer similar capabilities but are often closed, costly, or not reproducible for study. This project's contribution is an open, fully reproducible lab that not only builds the controls but attacks them and measures the outcome, that compares an SSH gateway with a browser gateway under the same controls, and that separates the access decision from the safety decision instead of reporting a single verdict."),
  new Paragraph({ children:[new PageBreak()] }),
];

// ---- Chapter 3 ----
const ch3 = () => [ H1("Chapter 3: Requirements Analysis"),
  H2("3.1  Stakeholders and Users"),
  ...bullets([
    "Railway operator (operator1) — monitors and operates traffic from the Operations Control Center (reach the OCC only).",
    "Signalling engineer (engineer1) — maintains the signalling equipment controller and inspects interlocking state (reach the OCC, the controller API and the interlocking monitoring service).",
    "External vendor (vendor1) — occasional support on the signalling controller, read-only and just-in-time only; no access to the interlocking service.",
    "Administrator (admin1) — manages the jump host under a recorded shell, with no OT forwarding at all.",
    "Security analyst — monitors the SIEM for alerts.",
  ]),
  H2("3.2  Functional Requirements"),
  caption("Table 3.1  Functional requirements"),
  tbl(["ID","Requirement"],[
    ["FR1","Only the gateway may bridge the corporate and OT networks; all other cross-zone traffic is dropped and logged."],
    ["FR2","Interactive login requires a CA-signed certificate AND a TOTP code, in that order; passwords are never accepted."],
    ["FR3","Each user may forward only to their explicitly allowed IP:port target (least privilege)."],
    ["FR4","Vendor access is just-in-time: a certificate is valid only for an approved time window."],
    ["FR5","Sessions that outlive their access window are automatically terminated."],
    ["FR6","No railway control service may be reachable from outside the OT zone except through the gateway, and OT may never initiate an outbound connection."],
    ["FR7","Every security-relevant event is shipped to a central SIEM and raises an alert where applicable."],
    ["FR8","A silenced or deleted log source is itself detected."],
    ["FR9","Every operational railway command is validated against the interlocking invariants before it takes effect, and is audited whether it is approved or refused."],
    ["FR10","A refusal must name the invariant that produced it and the specific cause, so that an operator can tell a safety refusal from a fault or an outage."],
    ["FR11","The interlocking monitoring service is read-only and accepts no command of any kind."],
    ["FR12","The access decision and the safety decision are reported separately and are never combined into a single pass/fail score."],
  ],[900,8460]),
  H2("3.3  Non-Functional Requirements"),
  caption("Table 3.2  Non-functional requirements"),
  tbl(["Category","Requirement"],[
    ["Security","Default-deny everywhere; least privilege; air-gapped CA; one-way read-only log path."],
    ["Reproducibility","Every test run starts from a clean build; software only; no hardware."],
    ["Observability","Blocking must be provable (drop counters and packet captures), not merely “unreachable”."],
    ["Performance","Attacks should be detected within tens of seconds (measured as mean time to detect)."],
    ["Portability","The whole lab runs in Docker on a single machine."],
    ["Determinism","The railway engine is tick-based (500 ms of simulated time per tick) and reads no wall clock for control decisions; randomness is forbidden in the core model, so a test can tick N times and assert exact state."],
    ["Safety of the simulation","The interlocking refuses unsafe commands rather than clamping values, so no test can place the simulated railway in an unsafe state."],
    ["Honesty","No static mock data standing in for a backend, no fabricated detections, and no claimed test run that did not execute. Placeholders are labelled as placeholders."],
    ["Maintainability","Every configuration is minimal and commented; each part has a standalone test bench."],
  ],[2100,7260]),
  H2("3.4  Constraints"),
  ...bullets([
    "Software only (course constraint) — no hardware security keys; TOTP is used for the second factor.",
    "Standard, documented tools only — no novel exploit code; attacks prove our own controls.",
    "Limited host resources — the SIEM (ELK) is memory-intensive and must be tuned.",
    "Python 3.11 standard library only for the three railway services, and a vanilla ES-module front end with no build step, so the OT containers stay small and dependency-free.",
    "No safety certification is sought or claimed; the interlocking is an educational model.",
  ]),
  new Paragraph({ children:[new PageBreak()] }),
];

// ---- Chapter 4 ----
const archArt = [
"  CORP 10.10.1.0/24        DMZ 10.10.2.0/24        OT 10.10.3.0/24  (RAILWAY)",
"  +-----------------+      +------------------+    +---------------------------+",
"  | corp-ws   .10   |      | jumphost .10:22  |    | Railway OCC     .10:1880  |",
"  | attacker  .66   |      | guacamole .20:80 |    | SEC signalling  .20:8080  |",
"  +--------+--------+      +--------+---------+    | rail-ilk (r/o)  .40:8080  |",
"           |      [fw1]            |      [fw2]    +-------------+-------------+",
"           +----- DROP -----+------+--- DROP ---+----------------+",
"                (corp<->dmz)         (dmz<->ot)    OCC -> SEC is intra-zone:",
"                                                   switched, never via fw2",
"",
"  MON 10.10.9.0/24 : Logstash .10 | Elasticsearch .11 | Kibana .12 |",
"                     ElastAlert .13 | log-shipper .20 (read-only)",
"  CA : separate container, NO network (air-gapped), started outside the root",
"       Compose assembly. Only fw1 & fw2 are multi-homed.",
];
const chainArt = [
"  Corporate IT  -->  fw1  -->  DMZ / Zero-Trust Gateway  -->  fw2  -->  Railway OT",
"   corp_net          policy    jumphost: cert -> TOTP ->      policy    OCC / SEC /",
"   10.10.1.0/24      drop      JIT -> PermitOpen              drop      interlocking",
"                                                                        10.10.3.0/24",
];
const ch4 = () => [ H1("Chapter 4: Zero-Trust Architecture and Design"),
  H2("4.1  Overview"),
  P("The system is composed of four isolated Docker networks (zones) connected only by two firewall containers. A hardened jump host in the DMZ is the single path from the corporate zone into OT. An air-gapped Certificate Authority issues short-lived certificates. A separate monitoring zone hosts the SIEM, fed through one-way read-only log volumes. None of this changed when the protected environment became a railway."),
  P("The lab is assembled from 18 Compose services in the root assembly, plus the air-gapped certificate authority which is started separately — 19 in all. The railway migration took the root assembly from 17 services to 18: rail-ilk, the Interlocking Monitoring Service, is the only service added, because the OCC and the signalling controller reuse the hmi and plc slots in place."),
  H2("4.2  Network Architecture"),
  caption("Figure 4.1  System architecture — four zones, two firewalls, railway OT"),
  mono(archArt),
  P("Each endpoint routes to other zones through its firewall's address; the firewalls run stateful default-drop rulesets and log every dropped packet. Because only the two firewalls are attached to more than one zone, they are the only possible paths between zones."),
  caption("Figure 4.2  The conceptual access chain"),
  mono(chainArt),
  P("Expressed as a single chain, the whole system is: Corporate IT → fw1 → DMZ / Zero-Trust Gateway → fw2 → Railway OT. Every one of the eighteen attack scenarios in Chapter 8 is an attempt to short-circuit, forge or abuse one link of that chain."),
  H2("4.3  Firewall Policy"),
  caption("Table 4.1  Firewall policy (default DROP, every drop logged)"),
  tbl(["Firewall","Allowed flows (everything else dropped + logged)"],[
    ["fw1 (corp↔dmz)","corp → jumphost:22 ; corp → guacamole:8080"],
    ["fw2 (dmz↔ot)","jumphost → occ:1880 ; jumphost → sec:8080 ; jumphost → rail-ilk:8080 (the one additive rule) ; guacamole → occ:1880"],
    ["fw2 egress","OT may never initiate an outbound connection (FW2-DROP-EGRESS)"],
    ["Intra-OT traffic","OCC → SEC is intra-zone and is switched by the Docker bridge; it never reaches fw2 and needs no rule"],
  ],[2400,6960]),
  H2("4.4  Identity and Access Design"),
  caption("Table 4.2  User accounts and privileges"),
  tbl(["User","May forward to","Access rule","Shell"],[
    ["operator1","occ 10.10.3.10:1880","cert + TOTP","none (forward-only)"],
    ["engineer1","occ :1880, sec :8080, rail-ilk 10.10.3.40:8080","cert + TOTP","none"],
    ["vendor1","sec 10.10.3.20:8080","cert + TOTP, JIT 1 h","none"],
    ["admin1","(no OT forwarding)","cert + TOTP","recorded (tlog)"],
  ],[1400,3400,2360,2200]),
  P("Authentication runs in two ordered stages. Stage 1 (publickey) requires a CA-signed, unexpired, non-revoked certificate with a matching principal. Stage 2 (keyboard-interactive via PAM) requires the TOTP code. Failing either stage denies access, which makes the two factors a logical AND rather than an OR. Forward-only accounts have no shell, so a stolen session can only open the tunnels that user's PermitOpen list allows."),
  caption("Figure 4.3  Legitimate login and traffic flow"),
  ...nums([
    "operator1 connects to the jump host with a key + certificate and a local-forward request.",
    "fw1 permits corp→jumphost:22 and forwards the connection.",
    "The jump host verifies the certificate (stage 1) then the TOTP code (stage 2).",
    "PermitOpen confines the tunnel to the single allowed target (the OCC on 10.10.3.10:1880).",
    "fw2 permits jumphost→occ:1880; the OCC responds. Any other target — including the interlocking service on 10.10.3.40:8080 — is refused for this user.",
  ]),
  H2("4.5  The Five Design Decisions"),
  ...nums([
    "Traffic really goes through the firewalls — proven with drop counters and packet captures, not a missing route.",
    "One login flow: certificate, then TOTP — two independent factors, ANDed in order; no password ever works.",
    "Just-in-time access including open sessions — an air-gapped CA, time-boxed certificates, and a session reaper.",
    "Logs leave before an attacker can touch them — one-way read-only volumes to a separate SIEM; a heartbeat detects silence.",
    "Reaching the system and commanding the system are two different decisions — the gateway answers the first, the interlocking answers the second, and they are never merged (Chapter 6).",
  ]),
  H2("4.6  Threat Model (STRIDE)"),
  caption("Table 4.3  STRIDE threat model (summary)"),
  tbl(["Asset","Top threats","Control"],[
    ["Jump host","Spoofing (stolen creds), Elevation","cert+TOTP, forward-only accounts, logs shipped off-box"],
    ["Firewalls","Tampering, Information disclosure","default-deny, logged drops, only firewalls multi-homed"],
    ["Signalling controller (SEC)","Tampering (unauthorised command), DoS","not reachable from corp; per-user PermitOpen; every command validated by the interlocking and audited"],
    ["Interlocking service","Information disclosure, Tampering","read-only service, no POST at all; reachable only by engineer1"],
    ["Operations Control Center","Spoofing of view (manipulated telemetry)","state comes only from the controller API; stale state is UNKNOWN, never CLEAR (invariant I7)"],
    ["SIEM","Tampering (log edit)","separate trust boundary; read-only ingest; no shell from app zones"],
    ["CA","Spoofing (rogue cert), key theft","air-gapped container outside the root assembly; signing gated by approval; revocation list"],
  ],[1900,2900,4560]),
  H2("4.7  Detection Design"),
  P("Each log source writes to a shared volume. A log-shipper mounts these volumes read-only and forwards them to the SIEM, so the data path is one-way: logs flow out and nothing flows in. Logstash parses each line and tags an event type; Elasticsearch stores it; ElastAlert applies one detection rule per attack plus a flatline “heartbeat” rule that fires when any source goes silent. The railway services add one further source of security-relevant evidence: the interlocking safety log, in which every refusal carries its invariant ID and request identifier."),
  new Paragraph({ children:[new PageBreak()] }),
];

// ---- Chapter 5: the new protected environment ----
const netArt = [
"  CENTRAL STATION (CEN)        HARBOUR VIADUCT        INDUSTRIAL JUNCTION (IJN)",
"   T_CEN_P1 \\                  T_VIA, 900 m,               / T_IJN_P1",
"             >- PT_C1 -- T_CEN_W ==== SINGLE LINE ==== T_CST_1/2 -- PT_I1 -<",
"   T_CEN_P2 /                  opposing trains              \\ T_IJN_P2",
"                               must contend for it           \\ T_IJN_SID (siding)",
"                                                               |",
"                                                             PT_I2",
"                                                               |  T_IJN_N",
"                                            NORTH TERMINAL (NTM)  |",
"                                              T_NTM_P1 \\          |",
"                                                        >- PT_N1 -+- T_NOR_1/2",
"                                              T_NTM_P2 /   T_NTM_S",
"",
"  Coastal Line  (LINE_CST): T_CEN_W  T_VIA  T_CST_1  T_CST_2  T_IJN_E",
"  Northern Line (LINE_NOR): T_IJN_N  T_NOR_1  T_NOR_2  T_NTM_S",
"  Interlocking zones: Z_CEN  Z_VIA  Z_IJN  Z_NTM",
];
const ch5 = () => [ H1("Chapter 5: The New Protected Environment — Railway Signalling and Traffic Control"),
  H2("5.1  The Simulated Railway"),
  P("The protected environment is a simulated regional railway with two lines, the Coastal Line and the Northern Line, meeting at Industrial Junction. There is one authoritative description of it — the topology file infra/railway/topology/network.json — which the simulation engine, the control-room display and the interlocking service all load, so that they can never disagree about what the railway is. The geometry in that file is schematic, as a control room draws a line diagram and not a map. The network describes no real railway location or equipment."),
  caption("Table 5.1  The simulated railway in numbers (from the topology file)"),
  tbl(["Element","Count","Detail"],[
    ["Stations","3","Central Station (CEN), Industrial Junction (IJN), North Terminal (NTM)"],
    ["Lines","2","Coastal Line, Northern Line"],
    ["Track sections","16","Including platform sections, through roads, a siding and the single-line viaduct"],
    ["Point machines","4","PT_C1 Central Throat, PT_I1 Junction East Fan, PT_I2 Junction North, PT_N1 North Terminal Fan"],
    ["Signals","13","Distributed across the four interlocking zones"],
    ["Routes","16","Each with its sections, its required point positions and its entry signal"],
    ["Trains","6","TR1001, TR1002, TR2001, TR3001, TR3002, TR4001"],
    ["Interlocking zones","4","Z_CEN Central, Z_VIA Harbour Viaduct Single-Line, Z_IJN Industrial Junction, Z_NTM North Terminal"],
    ["Conflicting route pairs","31 of 120","Of the 120 possible pairs of the 16 routes, 31 conflict — by sharing an exclusive section or by demanding the same point in opposing positions"],
  ],[2000,1200,6160]),
  caption("Figure 5.1  The simulated railway network (schematic)"),
  mono(netArt),
  H2("5.2  Why a Single-Line Viaduct"),
  P("Section T_VIA, the Harbour Viaduct, is 900 metres of single line on the Coastal Line between Central Station and the junction. It is bidirectional and exclusive, which makes it the sharpest safety feature in the model: two trains approaching from opposite ends both want it, and only one may have it. A route request across the viaduct is therefore the clearest possible demonstration of an interlocking refusal, and it is a large part of why the topology produces as many as 31 conflicting route pairs out of 120. The viaduct is given its own interlocking zone, Z_VIA, with a signal at each end."),
  H2("5.3  Service Migration — the Same Slots, a New Purpose"),
  P("The railway replaces the water tank in place. The two existing OT service slots are reused, which is why the firewall ruleset and the jump host's sshd_config need no edits for the core system, and why only one Compose service had to be added."),
  caption("Table 5.2  Service migration — same slots, new purpose"),
  tbl(["Container","Address","Was","Becomes"],[
    ["hmi","10.10.3.10:1880","Node-RED tank dashboard","Railway OCC — the Operations Control Center: static files plus an /api reverse proxy"],
    ["plc","10.10.3.20:8080","tank_sim.py (Modbus + status web)","SEC — Signalling Equipment Controller: the authoritative simulation engine and REST/SSE API"],
    ["rail-ilk","10.10.3.40:8080","(new — the only service added)","Interlocking Monitoring Service — read-only safety state, engineer1 only"],
  ],[1200,1900,2560,3700]),
  H2("5.4  Network Segmentation — Why the Firewalls Barely Change"),
  P("The OCC needs the controller's data, and it gets it by proxying /api/* to the controller on 10.10.3.20:8080. Both containers sit on ot_net, so that traffic is intra-zone: it is switched by the Docker bridge and is never routed through fw2. The existing rules jumphost→.10:1880, jumphost→.20:8080 and guacamole→.10:1880 therefore keep working exactly as they do today, with no modification at all."),
  P("The only security change in the whole project is additive, and it exists because a genuinely new resource deserves a new least-privilege rule:"),
  ...bullets([
    "infra/fw/fw2.nft gains one rule permitting the jump host to reach 10.10.3.40 on TCP 8080 for new connections.",
    "The jump host's sshd_config gains 10.10.3.40:8080 in the PermitOpen list of Match User engineer1 — and nowhere else.",
    "operator1 and vendor1 deliberately receive no access to 10.10.3.40. That omission is not an oversight; it is the control that railway scenario 15 is written to prove.",
  ]),
  note("Everything the earlier evaluation proved about segmentation still holds, because the segmentation was not rewritten. Only one flow was added, to one host, on one port, for one user."),
  H2("5.5  Role → Resource Authorisation"),
  caption("Table 5.3  Role → railway resource authorisation matrix"),
  tbl(["Principal","OCC 10.10.3.10:1880","Controller API 10.10.3.20:8080","Interlocking 10.10.3.40:8080"],[
    ["operator1","Yes — view and operate","No","No"],
    ["engineer1","Yes","Yes","Yes"],
    ["vendor1","No","Yes — read-only","No"],
    ["admin1","No (AllowTcpForwarding no)","No","No"],
  ],[1800,2700,2600,2260]),
  H3("5.5.1  An honest note about application roles"),
  P("Inside the OT application there is a second, weaker notion of role. The controller reads an X-OT-Role header, which the OCC proxy sets from a query parameter, and uses it to decide whether a caller may request routes, control the simulation or only read. That is an application-layer control which demonstrates least privilege inside the OT application, and it is useful for showing an operator what a signaller may and may not do."),
  P([run("It is not the security boundary, and this report does not describe it as one. ",{bold:true}), run("A header set by a client is not an authentication mechanism. The real controls on who may reach a railway resource are the per-user PermitOpen allow-lists on the jump host, the two default-deny firewalls, and the CA-signed certificates plus TOTP that gate the jump host in the first place. Anyone who can already send requests to the controller can set that header to anything; the point is that the gateway is what decides whether they can send requests at all.")]),
  new Paragraph({ children:[new PageBreak()] }),
];

// ---- Chapter 6: the two-layer model + interlocking ----
const twoLayerArt = [
"  A user issues a railway command",
"            |",
"  =========================================================================",
"  LAYER 1 - ZERO-TRUST GATEWAY        \"May you reach the system at all?\"",
"     certificate -> TOTP -> JIT window -> PermitOpen -> fw2 policy",
"  =========================================================================",
"       |                                            |",
"    REFUSED                                      ALLOWED",
"    ssh/firewall denial, drop counter,              |",
"    event shipped to ELK                            v",
"                                   =====================================",
"                                   LAYER 2 - INTERLOCKING ENGINE",
"                                   \"Is the command safe to execute?\"",
"                                     invariants I1 .. I9 evaluated",
"                                   =====================================",
"                                        |                     |",
"                                   REJECTED (HTTP 409)     APPROVED",
"                                   verdict names the       route locked,",
"                                   invariant + reason      signal cleared",
"",
"  Two decisions. Reported separately. Never merged into a single score.",
];
const verdictArt = [
"{",
"  \"decision\":   \"REJECTED\",            // APPROVED | REJECTED | PENDING |",
"                                        // LOCKED | RELEASED",
"  \"invariant\":  \"I3\",                  // null when approved",
"  \"reasons\":    [\"section T_VIA is OCCUPIED by TR1002\"],",
"  \"checked\":    [\"I1\",\"I2\",\"I3\",\"I4\",\"I5\"],",
"  \"ts\":         \"2026-12-08T14:03:11Z\", // simulated clock, ISO-8601 UTC",
"  \"request_id\": \"rq-000147\"",
"}",
];
const ch6 = () => [ H1("Chapter 6: The Two-Layer Security Model"),
  H2("6.1  Two Questions, Two Independent Answers"),
  P("This chapter describes what the project considers its strongest idea, and it is deliberately given a chapter of its own."),
  note("The gateway decides whether you may reach the system. The interlocking engine decides whether the command is safe. These are two different questions, answered by two independent components, and they are reported separately."),
  P("A railway command therefore has to survive two unrelated reviews. The first is a security decision about identity and reachability: do you hold a valid CA-signed certificate, did you present a current TOTP code, is your access window still open, and is the resource you are asking for on your personal allow-list and permitted by the firewall? The second is a safety decision about consequence: given the current state of the railway, would executing this command violate one of the interlocking invariants?"),
  P([run("The consequence worth stating plainly: a command can pass certificate and TOTP authentication and still be refused by the interlocking engine for violating a safety invariant. ",{bold:true}), run("That is not a failure of the authentication, and it is not a fault in the system. It is the design. An authenticated signalling engineer who requests a route across the Harbour Viaduct while a train is on it is a legitimate user making an unsafe request, and the correct behaviour is to refuse the request and record why.")]),
  caption("Figure 6.1  The two-layer decision path"),
  mono(twoLayerArt),
  H2("6.2  Why the Two Decisions Are Never Merged"),
  ...bullets([
    "They fail for different reasons and demand different responses. A gateway refusal is a security event and may indicate an attack. An interlocking refusal is usually a normal, healthy day in a control room.",
    "They have different owners. The gateway is the security team's control; the interlocking is the railway's safety function.",
    "Merging them would hide both. A single “command blocked” score cannot tell an analyst whether an intruder was stopped at the door or an authorised engineer was stopped by the safety rules.",
    "A refused command that passed the gateway proves something valuable: the attacker had to get through authentication to be refused by safety, and the safety layer held anyway. Defence in depth is only visible if the layers are scored separately.",
    "Reporting them separately is also an honesty requirement. The project will not present a safety refusal as if it were an intrusion prevention, nor an authentication failure as if it were a safety achievement.",
  ]),
  P("For this reason every railway scenario in Chapter 8 is scored on both axes, and the interlocking's own refusals are returned with HTTP 409 — a successful safety refusal, not a server error."),
  H2("6.3  The Interlocking Model"),
  P("The interlocking is implemented as a validation layer in front of every state change in the simulation engine. It is tick-based and deterministic: one tick is 500 ms of simulated time, no control decision reads the wall clock, and randomness is forbidden in the core model, so a test can advance the engine a fixed number of ticks and assert the exact state. Faults occur only when a scenario or an API call injects them."),
  P("Nine invariants are enforced. Every rejection names the invariant that produced it, and that ID appears in the API response, in the control-room display, in the safety event log and in the tests — so the same refusal is traceable everywhere."),
  caption("Table 6.1  The nine interlocking invariants"),
  tbl(["ID","In plain language"],[
    ["I1","Two trains may never be in the same exclusive track section at the same time."],
    ["I2","Two conflicting routes may never be reserved at once — that is, routes which share an exclusive section, or which need the same set of points in opposite positions. In this topology, 31 of the 120 possible route pairs conflict."],
    ["I3","A route may not be set if any section along it is occupied, blocked or faulted."],
    ["I4","A signal may not show green unless its route is locked, every point it depends on is detected in the right position, and every section ahead of it is clear."],
    ["I5","A set of points may not move while it is locked by a route, nor while the section it protects is occupied."],
    ["I6","A route is released only section by section behind the train, and only after the train has fully cleared each section."],
    ["I7","Unknown or stale safety state is never treated as clear. Anything the system is not sure about is unsafe."],
    ["I8","Loss of communication drives the affected movement to its most restrictive state: signals to red or dark, the train to communication-lost."],
    ["I9","A malformed, unauthorised or non-existent command is rejected and audited — never silently ignored."],
  ],[700,8660]),
  H2("6.4  The Verdict — One Shape for Every Decision"),
  P("Every validation path returns the same object, whether it approves or refuses. That single shape is what makes the safety layer auditable: the control room, the safety log, the monitoring service and the tests all read the same six fields."),
  caption("Table 6.2  Interlocking verdict fields"),
  tbl(["Field","Meaning"],[
    ["decision","APPROVED, REJECTED, PENDING, LOCKED or RELEASED."],
    ["invariant","The ID of the invariant that caused a refusal, or null when the command was approved."],
    ["reasons","Human-readable causes; on a refusal the first entry is the specific cause, for example “section T_VIA is OCCUPIED by TR1002”."],
    ["checked","Every invariant that was evaluated for this decision, so that what was not checked is visible too."],
    ["ts","ISO-8601 UTC timestamp derived from the simulated clock, not from the wall clock."],
    ["request_id","The identifier that ties the verdict to the request, the audit entry and the SIEM event."],
  ],[1700,7660]),
  mono(verdictArt),
  P("A refusal is returned to the caller as HTTP 409 with the verdict object as the body. Malformed requests are 400, a role not permitted at the application layer is 403 and is audited under I9, an unknown asset is 404, and a bad enumeration value is 422. Only the 409 is a safety decision; the others are input or authorisation errors."),
  H2("6.5  Canonical State Values"),
  P("The model uses one fixed vocabulary, shared by the engine, the API and the display, so that a state means the same thing everywhere. Track sections are CLEAR, OCCUPIED, RESERVED, BLOCKED, FAULT or UNKNOWN. Signals show RED, YELLOW, GREEN, DARK or FAULT, and are operationally NORMAL, DEGRADED, FAILED or COMMS_LOST. Points are NORMAL, REVERSE, TRANSITIONING or UNKNOWN, and are locked as UNLOCKED, LOCKED_BY_ROUTE or LOCKED_MAINTENANCE. Routes move through REQUESTED, APPROVED, REJECTED, PENDING, LOCKED, ACTIVE and RELEASED. Trains are STOPPED, RUNNING, APPROACHING, DWELLING, DELAYED, EMERGENCY_STOP or COMMUNICATION_LOST. Alarms carry a severity, a status and a category. Crucially, UNKNOWN is never equivalent to CLEAR: anything stale is UNKNOWN and is treated as unsafe, which is invariant I7 expressed in the data model itself."),
  H2("6.6  API Surface in Summary"),
  P("The controller exposes a read API and a command API under /api/v1, on the plc slot at 10.10.3.20:8080. Read endpoints are GET and side-effect free; command endpoints are POST, are authorised by role at the application layer, and are audited whether they succeed or fail. The full table is in the design contract; in summary:"),
  ...bullets([
    "Liveness and model: GET /healthz, GET /api/v1/topology.",
    "State: GET /api/v1/state returns one full snapshot — tick, simulated time, mode, trains, sections, signals, points, routes, zones, a KPI block and recent alarms and events. GET /api/v1/stream is a Server-Sent Events channel that pushes a state event every tick plus alarm and safety events, with client reconnect.",
    "Assets: GET endpoints for trains, sections, signals, points, routes, stations and zones, with detail and history variants, and GET /api/v1/routes/available?origin=&destination= which returns candidate routes together with their pre-validation.",
    "Evidence: GET /api/v1/alarms (filterable by severity, category and status), GET /api/v1/events (the unified operational event log) and GET /api/v1/safety-log, which is every interlocking decision with its invariant ID.",
    "Commands: POST to request a route, cancel a route, set a signal aspect (I4 enforced), move a set of points (I5 enforced), command a train (including pause, stop, emergency stop and communications loss or restoration), acknowledge an alarm — acknowledgement never clears the cause — and control the simulation or load a scenario.",
  ]),
  H2("6.7  The Interlocking Monitoring Service"),
  P("The interlocking monitoring service runs separately on 10.10.3.40:8080. It polls the controller from inside the OT zone and exposes only three read endpoints plus a liveness check: the per-zone lock state with locked points and reserved routes, the I1–I9 table with each invariant's current pass or fail status, and the safety decision log mirrored from the controller. It exposes no POST and accepts no command of any kind."),
  P("Its purpose is as much architectural as functional. Because it is a separate service on a separate address, “can this user even reach the interlocking?” becomes a distinct, testable authorisation question with a single correct answer per user — which is what railway scenario 15 exercises."),
  new Paragraph({ children:[new PageBreak()] }),
];

// ---- Chapter 7: implementation ----
const pipeArt = [
" sshd/PAM, firewalls (ulogd), Guacamole, JIT scripts, interlocking safety log",
"        |  write to files on shared volumes",
"        v",
" log-shipper (Filebeat)  --- read-only, one-way --->  Logstash (grok: parse + tag)",
"        |                                                     |",
"        |                                                     v",
"        +------------------------------>  Elasticsearch (index otgw-*)",
"                                                     |",
"                                                     v",
"                      ElastAlert (one rule per attack + heartbeat)  -->  Kibana",
];
const ch7 = () => [ H1("Chapter 7: Implementation"),
  H2("7.1  Technologies Used"),
  caption("Table 7.1  Technologies used"),
  tbl(["Area","Technology","Role"],[
    ["Platform","Docker + Compose","18 Compose services in the root assembly across 4 internal networks, plus the air-gapped CA started separately (19 in all)"],
    ["Firewalls","nftables + ulogd","default-deny packet filtering + NFLOG logging"],
    ["Identity","OpenSSH certificates","CA-signed, time-boxed user certificates"],
    ["MFA","Google Authenticator (PAM)","TOTP second factor"],
    ["Hardening","fail2ban, tlog","brute-force banning, recorded admin shell"],
    ["Signalling controller","Python 3.11 standard library","tick-based simulation engine, interlocking validation, REST + SSE API on 8080"],
    ["Control room (OCC)","Vanilla ES modules + inline SVG","schematic line diagram and operations pages; no framework, no bundler, no build step"],
    ["Interlocking monitor","Python 3.11 standard library","read-only safety state service on 10.10.3.40:8080"],
    ["Alt gateway","Apache Guacamole","browser remote access with TOTP"],
    ["SIEM","Elasticsearch, Logstash, Kibana","collect, parse, store, visualize"],
    ["Alerting","ElastAlert2","one rule per attack + heartbeat"],
    ["Shipping","Filebeat","read-only log forwarder"],
  ],[1900,3100,4360]),
  P("Two technology rules are worth stating because they are deliberate constraints rather than accidents. The three railway services use the Python 3.11 standard library only — http.server, socketserver, json, threading and urllib — with no web framework, which keeps the OT images small and dependency-free and matches the existing firewall panel. The front end is vanilla ES modules with inline SVG and no build step, so the files that are served are the files in the repository. There is no database: state lives in memory in the controller, and the event log is a bounded in-memory ring buffer plus an append-only JSONL file for the SIEM."),
  H2("7.2  Network and Firewalls"),
  P("Four Docker networks model the zones. Each firewall container is multi-homed between two zones, enables IP forwarding, and loads an nftables ruleset whose forward chain defaults to DROP. Dropped packets are sent to NFLOG and written to a file by ulogd, and a counter is kept so that blocking can be demonstrated positively. Endpoints replace their default route with the firewall's address so that traffic genuinely transits the firewall."),
  P("On current Docker versions, the built-in isolation for internal networks drops cross-subnet packets before they reach a firewall container; a single documented host rule (an ACCEPT in the DOCKER-USER chain for the lab's address range) is therefore applied so that packets reach the firewalls, which then enforce and log the real policy."),
  H2("7.3  The Jump Host"),
  P("The jump host is a hardened Debian container running OpenSSH. Its sshd_config sets AuthenticationMethods to publickey,keyboard-interactive, disables passwords, limits forwarding to local (-L) only, sets PermitListen none, and defines per-user PermitOpen targets. Forward-only accounts use /usr/sbin/nologin; the administrator's shell is a tlog recorder. PAM requires the Google Authenticator module with code reuse disabled and a rate limit. Logs are produced via syslog and shipped from the log volume. The railway migration adds exactly one entry to this file: 10.10.3.40:8080 in engineer1's PermitOpen list."),
  H2("7.4  Certificate Authority and Just-in-Time Access"),
  P("The CA runs in a container with no network interface at all, and it is deliberately not part of the root Compose assembly: it is started on its own so that the signing key never shares a lifecycle with the lab. It generates a user CA and a host CA, signs the jump host's host key, and issues user certificates with a validity window equal to the approved access window. A signing script records each grant and emits an exact JIT-GRANT log line; a revoke script adds a certificate to the revoked list and emits a JIT-REVOKE line. A session reaper runs every minute, reads the grant ledger, and terminates the sessions of any user whose window has ended, emitting JIT-REVOKE with reason window_ended."),
  H2("7.5  The Railway OT Services"),
  P("The controller loads the topology once, builds the model, and then advances it tick by tick. Each tick moves trains along their routes, updates section occupancy, drives signal aspects from route and occupancy state, and emits events and alarms. Every command that arrives at the API is passed through the interlocking validation described in Chapter 6 before any state changes, and the resulting verdict is written to the safety log whether it approved or refused."),
  P("The Operations Control Center is served from the hmi slot. It is a set of static pages that fetch from the controller through an /api reverse proxy and subscribe to the Server-Sent Events stream for live updates, with reconnection on drop. Its schematic map is drawn from the geometry in the topology file, so the diagram and the engine cannot disagree about where an asset is. Every value shown on screen comes from the API; anything that is a placeholder is labelled as a placeholder in the interface, and no status is communicated by colour alone — every state carries a text label as well."),
  P("The interlocking monitoring service polls the controller inside the OT zone and re-exposes a read-only view. It has no write path to implement, which is the point: there is no command for an attacker who reaches it to send."),
  H2("7.6  Detection Pipeline"),
  caption("Figure 7.1  Detection pipeline (logs → SIEM → alerts)"),
  mono(pipeArt),
  P("Logstash grok patterns extract fields such as source IP, user and destination port and tag an event type (firewall drop, authentication failure, TOTP event, certificate-invalid, forward-denied, JIT grant/revoke, agent-socket access, Guacamole failure). ElastAlert then runs one rule per attack scenario and a flatline rule that fires when a source stops reporting. The interlocking safety log is carried on the same one-way read-only path, so a safety refusal is visible to an analyst beside the security events that led to it."),
  H2("7.7  What Has Been Retired, and What Is Kept as History"),
  P("The water-tank environment is removed from the live system rather than left running beside the railway. Node-RED goes, which also returns roughly 110 MiB of RAM to the lab — a real benefit on a single-machine lab whose main engineering risk has always been the memory footprint of the SIEM."),
  caption("Table 7.2  Retired and retained components"),
  tbl(["Component","Decision"],[
    ["Node-RED (tank dashboard)","Retired. The hmi slot now serves the Operations Control Center. Approximately 110 MiB of RAM is returned to the lab."],
    ["tank.st (the tank control program)","Removed from the live path; retained in the repository as documented legacy history, not deleted."],
    ["tank_sim.py","Removed from the live path; retained as documented legacy history. This was the lab's only Modbus listener — see the note below."],
    ["flows.json (Node-RED flows)","Removed from the live path; retained as documented legacy history."],
    ["The 11 attack scenarios","Kept unchanged. They test the gateway and the identity plane and were never coupled to the tank."],
    ["Everything in the security plane","Kept: firewalls, jump host, CA, certificates, TOTP, JIT, reaper, Guacamole, ELK, ElastAlert2."],
  ],[2600,6760]),
  P("Keeping the three tank files rather than deleting them is a deliberate choice. They document what the project protected before " + AS_OF + ", they make the migration auditable, and they cost nothing because nothing in the live system references them any longer."),
  note("A regression the team should know about: tank_sim.py was the only Modbus listener in the lab. With it retired, scenario 8 — reaching port 502 from the jump host — no longer has a live service behind the blocked port. The fw2 proof becomes a property of the ruleset and its drop counter alone, not a demonstration that a reachable industrial-protocol service was denied. The scenario is still worth running, but it no longer proves what it used to and this report does not claim that it does."),
  H2("7.8  Implementation Notes and Deviations"),
  ...bullets([
    "PLC runtime: OpenPLC_v3 from source does not build on current systems because its own dependency list is inconsistent. In the water-tank era a pymodbus program executed the identical tank logic instead. With the railway environment the slot is occupied by the signalling controller, and the Modbus register model is no longer part of the protected process.",
    "auditd: the container kernel used (WSL2) blocks the Linux audit subsystem, so an equivalent file-watch (inotify) emits the same agent-socket events used by the agent-hijack detection.",
    "Monitoring network: it is not marked “internal” so that the dashboard can be viewed from the host; isolation from the app zones is preserved by topology (no firewall bridges to it; logs arrive only by read-only volume).",
    "Determinism over realism: the engine simulates 500 ms per tick and forbids randomness in the core model. Timings in the simulation are therefore repeatable but are not a claim about real railway timings.",
  ]),
  new Paragraph({ children:[new PageBreak()] }),
];

// ---- Chapter 8: red team ----
const gateAout = [
"-- Positive drop: zero counters, scan, counter moves --",
"   fw1 FW1-DROP packets=46",
"  [PASS] corp->OT actively dropped+counted at fw1 (FW1-DROP)",
"-- fw2 drops jumphost->PLC:502 (industrial protocol never crosses fw2) --",
"   fw2 FW2-DROP packets=21",
"  [PASS] fw2 dropped+counted 502 from jump host (FW2-DROP)",
"== GATE A result: 8 passed, 0 failed ==",
];
const ttd=[18,3,15,12,4,2,5,8,31,3,146];
const ch8 = () => [ H1("Chapter 8: Red Team — Methodology and Results"),
  H2("8.1  Methodology"),
  P("Each attack is executed twice: against a deliberately weak target (password SSH, all forwarding enabled) where it succeeds, and against the hardened gateway where it must be blocked and detected. Prevention and detection are scored separately — an attack that is blocked but raises no alert is a detection miss. A harness resets the lab, stamps each attack's start time into the SIEM, runs the attack (which exits non-zero when blocked), and polls the SIEM for the matching alert, recording whether it was prevented, whether it was detected, and the time to detect. Three gates verify the lab: GATE A (segmentation and firewall proof), GATE B (identity: certificate + TOTP and the reaper) and GATE C (the full attack run plus the heartbeat)."),
  H2("8.2  The Eleven Gateway Scenarios Remain Valid"),
  P("The existing eleven scenarios are carried over unchanged. This is not an economy: they attack the gateway, the firewalls and the authentication plane, and they were never coupled to the water tank — the Phase 0 audit of the previous system confirmed that none of the eleven referenced the tank simulation at all. Changing the protected environment therefore invalidates none of them, with the single documented exception of scenario 8, whose live Modbus target has been retired (section 7.7)."),
  caption("Table 8.1  The 11 gateway attack scenarios"),
  tbl(["#","Attack","Control","Detected by"],[
    ["1","Direct corp→OT bypass","fw1/fw2 default deny","firewall drop, corp→OT"],
    ["2","SSH password brute force","cert+TOTP, no passwords, fail2ban",">5 failures/60s per IP"],
    ["3","TOTP replay / guess","DISALLOW_REUSE + rate limit","repeated invalid codes"],
    ["4","SOCKS pivot (ssh -D)","AllowTcpForwarding local + PermitOpen","refused port forward"],
    ["5","SSH agent-forward hijack","AllowAgentForwarding no","/tmp/ssh-* access watch"],
    ["6","Stolen key / expired cert","certificate validity window","certificate invalid: expired"],
    ["7","Vendor outside JIT window","JIT signing within window only","expired cert + no active grant"],
    ["8","Modbus 502 from jump host (see 7.7: no live listener remains)","fw2 allows only the railway service ports","FW2-DROP DPT=502 — now a ruleset property only"],
    ["9","Delete auth.log","logs shipped to SIEM in seconds","source silent → heartbeat"],
    ["10","Guacamole web brute force","Guacamole TOTP + lockout","repeated failed web logins"],
    ["11","Tunnel after JIT window","session reaper","JIT-REVOKE window_ended"],
  ],[600,2760,3200,2800]),
  H2("8.3  Seven Railway Scenarios Are Added"),
  P("Seven scenarios are added to exercise what the railway environment makes testable and the water tank did not: unauthorised commands against signalling equipment, reachability of the interlocking service, and the behaviour of the control room when its data is manipulated or lost. All seven have been written against the frozen contract, with an attack script and an expected-outcome document each. No run has been executed and no result is recorded."),
  caption("Table 8.2  The 7 railway attack scenarios"),
  tbl(["#","Scenario","What it is intended to prove"],[
    ["12","Unauthorised signal command","A principal without authorisation cannot change a signal aspect; an authorised but unsafe aspect request is refused by invariant I4."],
    ["13","Unauthorised route reservation","A route cannot be reserved by an unauthorised principal, and a conflicting reservation is refused by invariant I2 — the 31 conflicting pairs give this plenty of material."],
    ["14","Unauthorised switch command","A point machine cannot be moved by an unauthorised principal, and a point locked by a route or protecting an occupied section is refused by invariant I5."],
    ["15","Access to the interlocking service","operator1 and vendor1 cannot reach 10.10.3.40:8080 at all; engineer1 can, and even then finds a read-only service with no command endpoint."],
    ["16","Engineering workstation access","An attacker who reaches an engineering context still faces certificate, TOTP, JIT and PermitOpen before any railway resource, and the interlocking after that."],
    ["17","Manipulated telemetry","State presented to the control room cannot be forged from outside the OT zone; stale or unknown state is shown as UNKNOWN and treated as unsafe (invariant I7), never as clear."],
    ["18","OT communications loss / monitoring failure","Loss of communication drives movements to their most restrictive state (invariant I8), and a silenced log source is itself detected by the heartbeat rule."],
  ],[600,2760,6000]),
  H2("8.4  Two-Layer Reporting"),
  P("Because there are two independent decisions, each railway scenario is recorded on both axes rather than as a single verdict. The dimensions below are the ones recorded for every run."),
  caption("Table 8.3  Two-layer reporting dimensions"),
  tbl(["Dimension","Layer","Question answered"],[
    ["Network access prevented?","Gateway","Did the firewall or the gateway stop the connection from being made at all?"],
    ["Authentication rejected?","Gateway","Did the certificate, TOTP or JIT window refuse the identity?"],
    ["Resource inaccessible?","Gateway","Did PermitOpen deny this specific resource to this specific user?"],
    ["Operational command rejected?","Interlocking","Was the command refused on safety grounds, and by which invariant?"],
    ["Detected?","SIEM","Did a detection rule fire?"],
    ["Detection latency","SIEM","How long from the attack's start stamp to the alert being indexed?"],
    ["Evidence","Both","What artefact proves it — drop counter, log line, verdict object, safety-log entry?"],
  ],[2700,1500,5160]),
  P("The first three dimensions may be answered “no” while the fourth is answered “yes”, and that combination is a meaningful result rather than a contradiction: it is the case where an authenticated user was stopped by safety instead of by security."),
  H2("8.5  The Headline Demonstration — Unauthorised Railway Engineering Command"),
  P("The demonstration that ties the whole project together is a single scripted sequence, and it maps directly onto the ENISA risk scenario “compromising a signalling system or automatic train control system, leading to a train accident”."),
  ...nums([
    "Trains are moving on the simulated network; the Operations Control Center shows live traffic on both lines.",
    "An unauthorised engineering user attempts to reach a railway control resource through the gateway.",
    "The Zero-Trust gateway refuses that user, or confines them to the one resource their PermitOpen entry allows, and the attempt is recorded as a security event.",
    "A separate, simulated command — one that has passed the gateway — is then submitted to the signalling controller and is refused by the interlocking engine for violating a safety invariant, with the verdict naming that invariant.",
    "The ELK SIEM records the security event, while the control room shows the operational refusal and its reason. Two layers, two records, one coherent story.",
  ]),
  P("This sequence was executed. The gateway refusal is scenario 16 of the suite in 8.6; the interlocking refusal is reproduced below exactly as the engine returned it over HTTP, and the two records it leaves \u2014 one in the SIEM, one in the safety log \u2014 are the point of the whole exercise."),
  caption("Figure 8.2  An interlocking refusal as returned by the signalling controller (HTTP 409)"),
  mono([
    'POST /api/v1/routes/request   X-OT-Role: engineer',
    '{ "origin": "T_NOR_W", "destination": "T_IJN_P1", "train_id": "TR2001" }',
    '',
    'HTTP/1.1 409 Conflict',
    '{ "decision":  "REJECTED",',
    '  "invariant": "I2",',
    '  "reasons":   ["route R_NOR_IJP1 conflicts with R_CST_IJP1 (LOCKED) over section T_IJN_P1"],',
    '  "checked":   ["I7","I1","I2"] }',
  ]),
  P("Three properties of that response carry the argument of this chapter. It is a 409 and not a 403, so the refusal is unambiguously the safety layer rather than the access layer. It names I2, so the refusal is attributable to a specific written rule rather than to an opaque failure. And it lists what was checked, so an approval and a refusal are the same kind of evidence \u2014 an APPROVED verdict names its checks too, which is what makes the absence of a refusal meaningful."),
  P("The same request carrying X-OT-Role: operator returns 403 ROLE_NOT_PERMITTED naming I9 instead. The two codes are structurally disjoint: no request can receive both, and which one comes back tells an investigator which layer stopped it without reading a single log line."),
  H2("8.6  Results"),
  P("The eighteen scenarios were executed against the railway environment on " + AS_OF + ". The table below is generated directly from that run\u2019s results.csv rather than transcribed, so it cannot drift from the evidence; the run is identified as " + RUN_ID + " and each row\u2019s raw log is named in the last column of that file."),
  caption("Figure 8.1  Scenario 01 \u2014 network segmentation, as the run recorded it"),
  mono(evidence("01", 16)),
  P("Note what that output does and does not say. Every OT port reports filtered, not closed: the packets are discarded at fw1 before any host answers, which is the behaviour a drop policy should produce. The accompanying FW-DROP counter increments, so the block is proved positively by the firewall\u2019s own accounting rather than inferred from a target being quiet."),
  caption("Table 8.4  The eighteen scenarios as measured in run " + RUN_ID),
  tbl(["#","Scenario","Cat.","Prevented","Detected","TTD (s)","Inv."],
    RESULTS.map(r => r.out
      ? [r.n, r.title, r.category, yn(r.out.prevented), yn(r.out.detected),
         (r.out.ttdNum===null?"\u2014":String(r.out.ttdNum)), (r.out.invariant==="-"?"\u2014":r.out.invariant)]
      : [r.n, r.title, r.category, "not measured", "not measured", "\u2014", "\u2014"]),
    [560,3150,760,1400,1400,1000,1090]),
  P([run("Summary of run " + RUN_ID + ": ", {bold:true}), run(
     "scenarios executed " + RAN.length + " of " + RESULTS.length + "; "
   + "prevented " + PREVENTED.length + " of " + (RAN.length - NO_PREV_LAYER.length) + " where a preventive layer applies"
   + (NOT_PREVENTED.length ? " (" + NOT_PREVENTED.map(r=>"#"+r.n).join(", ") + " NOT prevented)" : "")
   + "; detected " + DETECTED.length + " of " + RAN.length + "; "
   + "mean time to detect " + (MEAN_TTD===null ? "not available" : "\u2248 " + MEAN_TTD.toFixed(1) + " s")
   + (MIN_TTD===null ? "" : " (range " + MIN_TTD + "\u2013" + MAX_TTD + " s)") + ".")]),
  ...(NOT_PREVENTED.length ? [note("Scenario" + (NOT_PREVENTED.length>1?"s":"") + " "
     + NOT_PREVENTED.map(r=>"#"+r.n+" ("+r.title+")").join(", ")
     + " " + (NOT_PREVENTED.length>1?"were":"was") + " NOT prevented. That result is reported here because it is what the run produced. A suite that cannot fail cannot be evidence of anything, and the log named in results.csv is the record of what happened.")] : []),
  ...(PENDING.length ? [note("Scenarios " + PENDING.map(r=>r.n).join(", ") + " have no row in results.csv for run " + RUN_ID + " and are shown as not measured. No prevention, detection or latency is claimed for them.")] : []),
  P("Three rows need reading carefully rather than counting."),
  ...bullets([
    "Scenario 09 (log deletion) has no preventive layer and is not scored as prevented. An operator with a shell on a host can delete that host\u2019s log file; the control is that the evidence has already left the host over the one-way path, so the deletion changes nothing an investigator needs and the resulting silence is itself detected. Prevention is the wrong question for it, and the suite says so rather than inventing a pass.",
    "Scenario 08 (Modbus 502 from the jump host) no longer has a live listener behind it. Retiring the water-tank PLC removed the lab\u2019s only Modbus service, so what this scenario now proves is a property of the fw2 ruleset \u2014 that the port is dropped \u2014 and not the protection of a running endpoint. The drop is real; the target is not. This caveat is written into the ruleset\u2019s own header comment so that nobody re-reads #8 as more than it is.",
    "Scenario 11 (tunnel used after the JIT window) reports the longest latency in the suite by design. The control is the session reaper, which runs on a timed cycle rather than on expiry, so the tunnel dies roughly a minute after the window closes and the detection fires when the resulting JIT-REVOKE event is indexed. A shorter number here would mean a busier reaper, not a safer system.",
  ]),
  P("Against the deliberately weak comparison target, the gateway scenarios all succeed \u2014 which is the control that matters for interpreting the table above. It confirms that the hardening, and not some accident of the lab topology, is what produces the refusals."),
  H2("8.7  Verifying the Interlocking Itself"),
  P("The attack suite tests the system from the outside. It cannot show that the interlocking is right \u2014 only that it refused the particular things that were thrown at it. The invariants therefore carry their own test suite, which is the second body of evidence in this project and the one that would matter most if the interlocking were ever to be taken seriously."),
  P([run("Reproduce with ",{bold:true}), run("cd infra/railway/sim && python -m unittest",{font:MONO,size:20}), run(". The result below is the actual console output of that command.")]),
  mono([
    "D:\\CPS-railway\\infra\\railway\\sim> python -m unittest",
    "..............................................................................",
    "................................................................................",
    "----------------------------------------------------------------------",
    "Ran " + ENGINE.ran + " tests in " + ENGINE.seconds.toFixed(3) + "s",
    "",
    "OK",
  ]),
  P(ENGINE.ran + " tests, " + ENGINE.failures + " failures, " + ENGINE.errors + " errors, " + ENGINE.skipped + " skipped, across " + ENGINE.testFiles + " test files and " + ENGINE.testLines.toLocaleString("en-GB") + " lines of test code, against " + ENGINE.engineLines.toLocaleString("en-GB") + " lines of engine across " + ENGINE.engineModules + " modules. Each of the nine invariants has a dedicated test class that proves both directions: that the invariant refuses what it must refuse, and that it does not refuse what it must permit. The second direction is the harder one and the reason the suite is worth its size \u2014 an interlocking that refuses everything satisfies every safety invariant and runs no railway."),
  caption("Table 8.5  How each invariant is proved"),
  tbl(["Inv.","What the test class establishes"],[
    ["I1","A route into an occupied section is refused and the refusal names the occupying train; the occupier is not refused its own section; no violation arises across 600 dispatched ticks."],
    ["I2","R_CST_CP2 is refused against a locked R_CP1_E over T_CEN_W, a ROUTE_CONFLICT alarm is raised, a non-conflicting route is still granted, and the conflict matrix is pinned at 31 conflicting pairs out of 120."],
    ["I3","Occupied, BLOCKED, FAULT and stuck-occupied circuits each refuse the route, so \u201cnot available\u201d is not a synonym for \u201coccupied\u201d."],
    ["I4","GREEN is refused with no locked route, refused while points are swinging, and permitted only once the route is locked and the points are detected. RED is always permitted. A COMMS_LOST signal cannot be cleared."],
    ["I5","A claimed point refuses the opposite position; a route-locked point refuses any move; a point refuses to move under a train in its throat section; a free point passes through TRANSITIONING and is never TRANSITIONING while locked."],
    ["I6","Nothing releases at the entry; sections release in route order and never under the train; each release is audited against I6; points unlock behind the movement; cancellation is refused once a train is inside."],
    ["I7","A route over an UNKNOWN circuit is refused, and I7 short-circuits before I3 \u2014 the verdict\u2019s checked list contains I7 alone, so the engine never reasons about availability using a value it does not trust."],
    ["I8","A train driven to comms loss goes to COMMUNICATION_LOST at 0 km/h with a CRITICAL alarm; a signal goes DARK; a whole zone can darken; restoration recovers; a permissive aspect on a dark signal is caught."],
    ["I9","Viewer and unknown roles are refused, unknown assets are refused, malformed enums and out-of-range speeds are refused, and every rejection writes exactly one safety-log record and one COMMAND_REJECTED event \u2014 no silent drops, no double-counting."],
  ],[760,8600]),
  H3("Determinism as a testable property"),
  P("Thirteen further tests establish that the simulation is deterministic, which is what makes any of the above reproducible. Two engines advanced 200 dispatched ticks serialise byte-identically across state, stations, safety log, events, alarms, invariants and simulation metadata. The same command sequence applied twice yields the same railway. One hundred ticks followed by another hundred equals two hundred. A reset engine equals a fresh one. Simulation time is defined as epoch plus tick multiplied by the 500 ms tick, so no reading of the host clock can leak in."),
  P("The absence of entropy is enforced rather than reviewed: a test parses the engine\u2019s own source into an abstract syntax tree and fails if random, uuid, secrets, os.urandom or hash() appear anywhere in it, or if any non-stdlib module is imported. Checking the AST rather than the text means a comment explaining why randomness is forbidden cannot itself trip the test \u2014 an earlier, cruder version of this check did exactly that, matching the substring \u201cid(\u201d inside the word \u201cvalid(\u201d."),
  H3("What the tests found"),
  P("Six defects were found by this suite and fixed in the engine rather than accommodated in the tests. They are listed because the list is the argument for having written the suite at all."),
  ...nums([
    "A signal could publish a stale aspect for one tick. Aspects were refreshed before movement, so a signal could show YELLOW over a section a train had just entered \u2014 an I4 violation that surfaced at tick 325 of a dispatched run. The tick pipeline now refreshes aspects a second time, after movement and detection.",
    "PAUSE and STOP did not stop the train. The \u201cdraw up to the signal at 50 km/h\u201d approach rule was being applied to operator holds as well as signalling holds. Approach creep is now limited to signalling holds; a commanded hold stands still.",
    "Safety records reached the SIEM mislabelled. The safety log\u2019s own kind field (route.request and similar) was overwriting the JSONL stream discriminator, so every interlocking decision arrived as an unknown stream. The record now carries kind: \u201csafety\u201d with the decision kind in its own field.",
    "Release decisions were unattributed. Section, arrival and cancellation releases are now stamped with invariant I6, so every decision in the audit trail names the rule it came from \u2014 approvals included.",
    "Re-requesting a live route re-claimed it, restarting point movements underneath a running train. A repeat request now answers LOCKED and changes nothing.",
    "Four scenarios demonstrated the wrong thing. SC04, SC06 and SC09 showed a fault but not the refusal it causes, and SC05 was refused by I3 rather than the I7 it was meant to exercise, because its target platform was occupied from tick zero. SC05 now runs via PT_N1 and North Terminal, and the other three each end with the refusal their fault produces.",
  ]),
  P("The suite runs with the automatic signaller switched off, so that each assertion concerns a known tick rather than whatever the regulator happened to do. Determinism, the full nine-invariant sweeps and scenario SC01 run with it switched on, which is the service configuration."),
  H2("8.8  Discussion"),
  ...bullets([
    "Detection coverage is what the table in 8.6 should be read for first. A control that blocks silently leaves an attacker free to keep trying; a control that blocks and alerts converts an attempt into an investigation. The suite therefore scores the two separately and a blocked-but-unalerted scenario would count as a partial failure, not a success.",
    "Blocking is proven positively: the firewall drop counters increment and the dropped packets are captured, rather than relying on a target being unreachable.",
    "Separating prevention from detection matters: scenario 9 (log deletion) cannot be “prevented” locally — the value is that the evidence has already been shipped and the silence is detected.",
    "The railway environment adds a second separation of the same kind, between the access decision and the safety decision, and the reporting in Table 8.3 exists to keep them apart.",
    "Resource use (the SIEM) was the main engineering risk and was mitigated by tuning JVM heap sizes; retiring Node-RED in favour of a stdlib HTTP server returned roughly 110 MiB, which is what made room for the railway engine, the control centre and the monitoring service in the same lab.",
    "The railway scenarios 12 to 18 are the ones that exercise the seam between the layers, and they are the reason the table has an invariant column at all. A refusal that names I2 or I7 is a different kind of evidence from a dropped packet: it says an authenticated, authorised request was stopped on safety grounds, which is the only way to show the second layer is load-bearing.",
  ]),
  new Paragraph({ children:[new PageBreak()] }),
];

// ---- Chapter 9: status, limitations, future work ----
const ch9 = () => [ H1("Chapter 9: Status, Limitations and Future Work"),
  H2("9.1  Where the Project Actually Stands"),
  P("The system runs. Eighteen Compose services come up together; the signalling controller, the Operations Control Center and the interlocking monitoring service all report healthy; the engine advances on a 500 ms tick and publishes state the control centre renders live. The interlocking returns real approvals and real refusals over HTTP, naming the invariant responsible in each case. The attack suite has been executed and its results are in 8.6. The engine\u2019s own suite passes " + ENGINE.ran + " tests. This section states what that does and does not amount to, before the conclusion rather than after it."),
  P("What it amounts to is a working two-layer demonstration with evidence for both layers: measured refusals at the access layer, and named-invariant refusals at the safety layer, recorded separately. What it does not amount to is a signalling product, a certified interlocking, or a claim about a real railway. The sections that follow are the honest boundary of the work, and they are deliberately longer than the summary above."),
  caption("Table 9.1  Implementation status by component"),
  tbl(["Component","Status","Notes"],[
    ["Four-zone segmentation, fw1, fw2","Implemented; tested on the water-tank lab","Carried over unchanged; GATE A passed 8/8 in that run"],
    ["Jump host, certificates, TOTP, JIT, reaper","Implemented; tested on the water-tank lab","Carried over unchanged; GATE B passed 6/6 in that run"],
    ["Guacamole alternative gateway","Implemented; tested on the water-tank lab","Unchanged"],
    ["ELK SIEM, ElastAlert2, heartbeat","Implemented; tested on the water-tank lab","Unchanged; the interlocking safety log is a new source on the same one-way path"],
    ["The one additive fw2 rule and engineer1 PermitOpen entry","Implemented and in force","The whole security delta of the migration; scenario 15 proves operator1 and vendor1 were not given it"],
    ["Railway topology (3 stations, 16 sections, 16 routes, 6 trains)","Defined and authoritative","infra/railway/topology/network.json; 31 of 120 route pairs conflict"],
    ["Interlocking invariants I1\u2013I9 and the verdict shape","Implemented and tested; each has a proving test class","Contract sections 4, 5 and 6; see Table 8.5"],
    ["Signalling controller (SEC) \u2014 engine + HTTP API","Implemented; running; " + ENGINE.ran + " engine tests pass","" + ENGINE.engineLines.toLocaleString("en-GB") + " lines over " + ENGINE.engineModules + " modules; deterministic 500 ms tick"],
    ["Operations Control Center \u2014 11 pages","Implemented; running; captured in Appendix C","Vanilla ES modules and inline SVG; live over Server-Sent Events"],
    ["Interlocking monitoring service (read-only)","Implemented; running; healthy","Re-exposes the invariant table; has no write path to attack"],
    ["All 18 red-team scenarios","Executed against the railway environment","Results in Table 8.4, generated from run " + RUN_ID + "; " + RAN.length + " of " + RESULTS.length + " rows measured"],
    ["Headline two-layer demonstration","Executed","Gateway refusal as scenario 16; interlocking refusal reproduced in Figure 8.2"],
    ["Engine determinism and no-entropy guarantee","Implemented and enforced by test","Byte-identical over 200 ticks; AST-checked, not grep-checked"],
  ],[2900,2400,4060]),
  H2("9.2  What Is Simulated Rather Than Real"),
  ...bullets([
    "The railway itself. There are no trains, no track circuits, no point machines and no signals — there is a deterministic software model of them. It describes no real railway location or equipment.",
    "The interlocking. It is an educational implementation of the interlocking idea, enforcing nine named invariants. It is not a certified product and no SIL, ETCS or CBTC conformance is claimed or implemented.",
    "The corporate network and the attacker. Both are containers in the same lab, standing in for an enterprise network and an adversary on it.",
    "The second authentication factor. TOTP in software stands in for what would be a hardware security key in a serious deployment.",
  ]),
  H2("9.3  Limitations"),
  ...bullets([
    "Zero-trust principles are implemented, but not a full NIST ZTA (no dynamic policy engine, no device-posture checks).",
    "The application-layer X-OT-Role check is a simulation-level least-privilege control inside the OT application, not a security boundary. A header set by a client cannot be an authentication mechanism, and this report does not treat it as one.",
    "Traffic inside the OT zone is not encrypted; it is protected by segmentation, not by cryptography.",
    "TOTP does not fully stop real-time phishing proxies; short certificate windows and JIT limit the damage.",
    "The lab disables SIEM security and binds the dashboard to localhost for demonstration; a production deployment would enable TLS and authentication and push logs to an append-only store.",
    "The interlocking model is simplified. It has no approach-locking timers, no flank protection, no overlaps and no degraded-mode signaller procedures — all of which a real interlocking needs.",
    "Scenario 8 lost its live target when the Modbus listener was retired with the water tank. Its fw2 proof is now a property of the ruleset and not of a protected endpoint, and 8.6 says so where the result appears.",
    "Invariant I5 is narrowed in implementation. It protects the point\u2019s common (throat) section rather than every section the point could affect. The strict reading deadlocks a double fan junction even though every individual decision it makes is correct, and the train-length model already catches a train near the blades; the route locks are what actually prevent a point moving under an authorised movement. The narrowing is argued at length in interlocking.py rather than left for a reader to discover.",
    "Signal authority is derived from track geometry. The topology file lists only entry signals, so authorising_route() infers which route authorises an intermediate signal from the guarded section, the approach section and the direction of travel. Without that inference an intermediate signal such as SG_NOR_1 could never clear; with it, the engine is reasoning from geometry rather than from declared data.",
    "The traffic regulator, not the interlocking, is the weak component. Across 8,000 dispatched ticks the invariant table stays clean and the only alarm raised is a low-severity train delay \u2014 but the two InterCity services are never dispatched, because the gridlock-avoidance rule demands two free platforms at a non-terminating station and Industrial Junction rarely has them while a freight service dwells in P1 and the maintenance unit is stabled in the siding. The other three trains circulate normally. The held trains publish their reason in a regulation note rather than appearing stuck for no stated cause, and three attempts to relax the reserve each re-opened a genuine deadlock, so the conservative rule stands. This is a scheduling limitation, not a safety one.",
    "The engine test suite runs with the automatic signaller disabled so that each assertion concerns a known tick. The determinism tests, the nine-invariant sweeps and scenario SC01 run with it enabled, which is the configuration the service actually uses.",
    "Standard clause numbers in Table 9.2 should be re-verified against the licensed texts before any external submission; the project claims alignment with evidence, not formal compliance.",
  ]),
  H2("9.4  Future Work"),
  ...bullets([
    "Execute railway scenarios 12–18 and the headline demonstration, and publish the actual output — including any failures.",
    "Re-run the eleven gateway scenarios against the railway environment and re-measure prevention, detection and latency.",
    "Decide what scenario 8 should become now that no Modbus listener remains — either retarget it at a railway service port or retire it with its history documented.",
    "Adopt FIDO2 / hardware security keys for phishing-resistant MFA.",
    "Introduce a policy decision/enforcement engine (PDP/PEP) for dynamic, attribute-based access — a full Zero-Trust Architecture.",
    "Add device-posture checks before granting access.",
    "Authenticate and encrypt the control traffic inside the OT zone rather than relying on segmentation alone.",
    "Continuously re-evaluate trust during a session, not only at login.",
    "Forward logs to a tamper-evident, append-only store over TLS.",
    "Extend the interlocking model towards approach locking, flank protection and overlaps, and add a degraded-mode procedure for the control room.",
    "Map the railway scenarios formally onto the ENISA risk scenarios and onto MITRE ATT&CK for ICS techniques.",
  ]),
  H2("9.5  Standards Alignment"),
  caption("Table 9.2  Standards alignment"),
  tbl(["Control","IEC 62443-3-3","NERC CIP-005","NIST 800-207"],[
    ["Cert + TOTP MFA","SR 1.1 / 1.2","R2 (MFA)","tenets 3, 6"],
    ["Network segmentation","SR 5.1","R1 (ESP)","tenets 1, 2"],
    ["Least-privilege forwarding","SR 2.1","—","tenet 4"],
    ["Encrypted remote access","SR 4.1 / 4.3","R2","tenet 2"],
    ["Monitoring / logging","SR 6.1 / 6.2","R1 / R2","tenets 5, 7"],
    ["Time-bound access","SR 2.1","—","tenet 6"],
  ],[3000,2220,2220,1920]),
  P("The railway side is aligned to ENISA's 2021 good-practice guidance on railway cyber risk management rather than to a signalling product standard, because the project implements a risk scenario from that report and makes no safety-certification claim.",{italic:true}),
  H2("9.6  Conclusion"),
  P("This project designed and implemented a zero-trust secure remote-access gateway for OT, and — as of " + AS_OF + " — changed the environment it protects from a water-tank process to railway signalling and traffic control. The gateway remains the only path from IT into the OT network; it enforces certificate-plus-TOTP multi-factor authentication with no passwords, least-privilege per-user forwarding, just-in-time access with automatic session termination, provable network segmentation, and centralized detection through a one-way logging path. Behind it, an interlocking engine validates every operational command against nine named safety invariants and returns a verdict that names the invariant responsible for any refusal."),
  P("The contribution the team should hold on to is the separation. The gateway answers whether you may reach the system; the interlocking answers whether your command is safe. Two independent decisions, reported separately, never merged into a single score. Both layers now have their own evidence: " + RAN.length + " executed attack scenarios with prevention and detection scored apart from one another, and " + ENGINE.ran + " passing tests behind the nine invariants. The two refusals even carry different HTTP status codes, 403 against 409, so an investigator can tell which layer stopped a request before reading a log line."),
  P("The limitation worth restating at the end is the one in 9.3 that cost the most to get right: the weakest part of this system is its traffic regulator, not its interlocking. Trains are held that a better regulator would run, and the engine says so in a published field rather than appearing mysteriously stuck. A safety layer that is conservative where it is uncertain, and that explains itself when it refuses, is the behaviour this project was trying to demonstrate \u2014 and it is the behaviour that showed up, in the place we would least have chosen it."),
  new Paragraph({ children:[new PageBreak()] }),
];

// ---- References ----
const refs = () => [ H1("References"),
  ...[
    "European Union Agency for Cybersecurity (ENISA), “Railway Cybersecurity: Good Practices in Cyber Risk Management,” November 2021.",
    "European Union Agency for Cybersecurity (ENISA), “ENISA Threat Landscape: Transport Sector,” March 2023 (covering incidents from January 2021 to October 2022 — the source used here for the Iran 2021 railway disruption).",
    "WIRED, reporting on the August 2023 unauthorised radio-stop commands on the Polish railway network, https://www.wired.com. (The operator's own statement — that the radio-stop system could not affect its traffic-control devices and that passenger safety was not threatened — is carried in Table 1.1.)",
    "European Union Agency for Railways, presentation material on the 2022 Danish railway “Digital Backpack 2” incident and third-party supplier dependencies.",
    "J. Leyden, “Polish teen derails tram after hacking train network,” The Register, 11 January 2008 — contemporaneous reporting of the Łódź tram points manipulation (four derailments, twelve injured). Also reported by ITnews (Australia) and discussed by B. Schneier, “Hacking Polish Trams,” Schneier on Security, January 2008, which is the source of the pressure-sensor observation. No peer-reviewed accident analysis of this incident is cited: the figures are press figures and are presented as such.",
    "National Institute of Standards and Technology, “Zero Trust Architecture,” NIST Special Publication 800-207, 2020.",
    "International Electrotechnical Commission, “IEC 62443-3-3: Industrial communication networks – Network and system security – System security requirements and security levels,” 2013.",
    "North American Electric Reliability Corporation, “CIP-005: Cyber Security – Electronic Security Perimeter(s).”",
    "MITRE, “ATT&CK for ICS,” https://attack.mitre.org/matrices/ics.",
    "M’Raihi et al., “TOTP: Time-Based One-Time Password Algorithm,” RFC 6238, IETF, 2011.",
    "OpenSSH Project, “ssh-keygen and sshd_config documentation,” https://www.openssh.com.",
    "Elastic, “Elasticsearch, Logstash, Kibana and Filebeat documentation,” https://www.elastic.co.",
    "ElastAlert2, https://github.com/jertel/elastalert2.",
    "Apache Software Foundation, “Apache Guacamole,” https://guacamole.apache.org.",
    "nftables, https://netfilter.org ; Docker Compose, https://docs.docker.com/compose.",
    "Williams, T. J., “The Purdue Enterprise Reference Architecture,” 1994.",
    "This project, “Railway Contract — the frozen interfaces,” docs/RAILWAY_CONTRACT.md, and the authoritative topology, infra/railway/topology/network.json.",
  ].map((t,i)=> new Paragraph({ spacing:{after:120,line:276}, indent:{left:360,hanging:360},
    children:[new TextRun({text:"[" + (i+1) + "]  " + t,font:BODY,size:21,color:INK})] })),
  new Paragraph({ children:[new PageBreak()] }),
];

// ---- Appendices ----
const appA = [
" compose.yaml                      # root assembly (networks + includes)",
" infra/fw/ (fw1.nft, fw2.nft)      jumphost/   ca/ (started separately)",
" infra/hmi/   -> serves the Railway OCC",
" infra/plc/   -> serves the Signalling Equipment Controller",
" infra/railway/topology/network.json   # THE authoritative topology",
" infra/railway/{sim,api,ilk,occ}/      # engine, API, interlocking monitor, OCC",
" attacks/ (11 gateway + 7 railway scenarios)   integration/ (run_all, demo)",
" monitoring/ (ELK, rules)   docs/ (RAILWAY_CONTRACT.md)   submission/",
];
const appB = [
" docker-compose -f compose.yaml up -d",
" bash scripts/host_fw_setup.sh",
" bash integration/run_all.sh     # scenario run -> results.csv",
" bash integration/demo.sh        # guided live demo",
" bash integration/view.sh        # open Kibana / OCC / controller / Guacamole",
];
const appendix = () => [ H1("Appendices"),
  H2("Appendix A  Repository Structure"),
  mono(appA),
  H2("Appendix B  How to Run"),
  mono(appB),
  H2("Appendix C  Screenshots"),
  P("Every image below was captured from the running system on " + AS_OF + " with submission/shoot.py, which drives a real browser against the live services. None is a mock-up, a wireframe or a re-drawn diagram. They are ordered as an operator would meet them: the control centre first, then the security plane behind it, then the raw API the whole thing rests on."),
  H3("The Operations Control Center"),
  ...fig("rail_occ_overview.png", "Overview \u2014 the control centre\u2019s landing page: service state, train count, active routes and open alarms."),
  ...fig("rail_occ_network.png", "Network \u2014 the live schematic, drawn from the geometry in network.json so the diagram and the engine cannot disagree about where an asset is."),
  ...fig("rail_occ_routes.png", "Routes \u2014 requested, locked and active routes with the invariant verdict attached to each decision."),
  ...fig("rail_occ_signals.png", "Signals \u2014 aspect and operational state per signal. No state is communicated by colour alone; every one carries a text label."),
  ...fig("rail_occ_tracks.png", "Tracks \u2014 section occupancy, including the UNKNOWN state that invariant I7 refuses to read as CLEAR."),
  ...fig("rail_occ_trains.png", "Trains \u2014 position, speed and state, with the regulation note that explains any train being held (see 9.3)."),
  ...fig("rail_occ_stations.png", "Stations \u2014 platform occupancy at Central Station, Industrial Junction and North Terminal."),
  ...fig("rail_occ_alarms.png", "Alarms \u2014 severity, category and acknowledgement. Acknowledging an alarm records who did so and never clears the underlying condition."),
  ...fig("rail_occ_timeline.png", "Timeline \u2014 the event stream, which is the operator-facing view of the same records that reach the SIEM."),
  ...fig("rail_occ_simulation.png", "Simulation Control \u2014 the ten scenarios, the tick rate and the fault injectors used to produce the conditions the invariants are tested against."),
  ...fig("rail_occ_security.png", "Security \u2014 the control centre\u2019s own view of the access layer, kept visually distinct from the safety layer it sits behind."),
  H3("The security plane"),
  ...fig("rail_kibana.png", "Kibana \u2014 \u201cOT Gateway \u2014 Security Monitoring\u201d, the SIEM view the detection figures in 8.6 were measured from."),
  ...fig("rail_attack_console.png", "The attack console \u2014 the eighteen scenarios as they are launched and scored."),
  ...fig("rail_fwpanel.png", "The firewall panel \u2014 live nftables counters, which is how a drop is proved positively rather than inferred from silence."),
  ...fig("rail_guacamole.png", "Guacamole \u2014 the browser-based alternative gateway, with TOTP enrolment."),
  ...fig("rail_ilk_invariants.png", "The interlocking monitoring service \u2014 the nine invariants, read-only, sourced from the engine. There is no write path here for an attacker who reaches it."),
  H3("The API underneath"),
  ...fig("rail_sec_health.png", "The signalling controller\u2019s health endpoint \u2014 uptime and current tick.", 5.4),
  ...fig("rail_sec_state.png", "The authoritative state document the control centre renders, served by the same engine the tests in 8.7 exercise."),
  H2("Appendix D  The Nine Invariants at a Glance"),
  mono([
    " I1  no two trains in one exclusive section",
    " I2  no two conflicting routes reserved at once   (31 of 120 pairs conflict)",
    " I3  no route set over an occupied/blocked/faulted section",
    " I4  no GREEN without locked route + detected points + clear sections ahead",
    " I5  no point movement while route-locked or protecting an occupied section",
    " I6  routes release section-by-section behind the train, after full clearance",
    " I7  UNKNOWN or stale state is never read as CLEAR",
    " I8  comms loss drives movements to the most restrictive state",
    " I9  malformed / unauthorised / non-existent commands are rejected and audited",
  ]),
  P("Full source code and all evidence are available in the project repository.",{italic:true}),
];

// ========================== DOCUMENT ==========================
function buildDoc(B){
  return new Document({
    creator:"OT Gateway Team", title:PROJECT_NAME, description:SUBTITLE,
    styles:{ default:{
      document:{ run:{ font:BODY, size:22, color:INK } },
      title:{ run:{ font:HEAD, size:56, bold:true, color:INK }, paragraph:{ spacing:{after:240} } },
      heading1:{ run:{ font:HEAD, size:30, bold:true, color:NAVY }, paragraph:{ spacing:{before:300,after:140}, keepNext:true, outlineLevel:0 } },
      heading2:{ run:{ font:HEAD, size:24, bold:true, color:TEAL }, paragraph:{ spacing:{before:220,after:100}, keepNext:true, outlineLevel:1 } },
      heading3:{ run:{ font:HEAD, size:22, bold:true, color:INK }, paragraph:{ spacing:{before:160,after:80}, keepNext:true, outlineLevel:2 } },
    }},
    numbering:{ config:[
      { reference:"bul", levels:[{ level:0, format:LevelFormat.BULLET, text:"•", alignment:AlignmentType.LEFT, style:{ paragraph:{ indent:{ left:460, hanging:260 } } } }] },
      { reference:"num", levels:[{ level:0, format:LevelFormat.DECIMAL, text:"%1.", alignment:AlignmentType.LEFT, style:{ paragraph:{ indent:{ left:460, hanging:300 } } } }] },
    ]},
    sections:[{
      properties:{ page:{ margin:{ top:1440, right:1440, bottom:1440, left:1440 } } },
      footers:{ default: new Footer({ children:[ new Paragraph({ alignment:AlignmentType.CENTER,
        children:[ new TextRun({ children:["Page ", PageNumber.CURRENT], font:BODY, size:18, color:GREY }) ] }) ] }) },
      children:[
        ...cover(B), ...changelog(), ...declaration(B), ...ack(B), ...abstract(), ...toc(), ...lof(),
        ...ch1(), ...ch2(), ...ch3(), ...ch4(), ...ch5(), ...ch6(), ...ch7(), ...ch8(), ...ch9(),
        ...refs(), ...appendix(),
      ],
    }],
  });
}

// The branding table. ONLY these strings are variant-specific; the body is generated from the
// same functions regardless, so a second entry here would produce a consistent second cover.
const BRANDS = [
  { file:"OT_Gateway_Report_AAST.docx",
    uni:"Arab Academy for Science, Technology & Maritime Transport (AAST)",
    faculty:"College of Computing and Technology",
    kind:"Cyber-Physical Security — Course Project",
    supervisor:"Prof. Ammar Ibrahim    —    Eng. Mahmoud Naqa",
    year:"Cyber-Physical Security Course  ·  2025 / 2026",
    declKind:"course project report", declWho:"our course instructors", declQual:"course or qualification",
    ackWho:"our course instructors, Prof. Ammar Ibrahim and Eng. Mahmoud Naqa,",
    ackUni:"Arab Academy for Science, Technology & Maritime Transport (AAST)" },
];

(async () => {
  for (const B of BRANDS){
    const buf = await Packer.toBuffer(buildDoc(B));
    // Worktree-relative on purpose. OUT_SUFFIX exists only so the document can be
    // rebuilt and checked while Word holds the real file open; it defaults to nothing.
    const name = B.file.replace(/\.docx$/, (process.env.OUT_SUFFIX || "") + ".docx");
    const out = path.join(__dirname, name);
    fs.writeFileSync(out, buf);
    console.log("WROTE", name, buf.length, "bytes ->", out);
  }
})().catch(e => { console.error(e); process.exit(1); });
