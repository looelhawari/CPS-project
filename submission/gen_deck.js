// submission/gen_deck.js (owner: WS8-DECK) — builds the final AAST slide deck.
//
// The body is built once, by buildDeck(): every slide is registered on S by name and
// then emitted in the order given by ORDER, so the running order is one list to edit
// and the footers renumber themselves. Only the title slide varies per variant, and
// there is now exactly one variant (AAST). Never hand-edit the .pptx — edit here and
// re-run `node gen_deck.js` from this directory.
//
// The project is a zero-trust secure remote-access gateway at the IT/OT boundary. The
// PROTECTED ENVIRONMENT behind it is a simulated railway signalling and traffic-control
// system, whose interlocking engine judges command safety independently of identity.
// The deck follows the thirteen required presentation sections, each opened by a
// numbered divider; the final slide is a 28-minute presenter's running order.
// This deck is FINAL: it describes what was built and measured, not what is planned.
// Facts come only from docs/RAILWAY_CONTRACT.md, infra/railway/topology/network.json,
// infra/railway/sim/railsim/, infra/fw/fw2.nft, the engine test run and the attack
// result CSVs. Nothing here is invented.

const pptxgen = require("pptxgenjs");
const path = require("path");

// ---- fixed branding: do not change these strings ----
const PROJECT  = "Zero-Trust Secure Remote Access Gateway for OT";
const SUBTITLE = "Protected environment: Railway Signalling & Traffic Control";
const ASOF     = "8 December 2026";

// ============================================================================
// MEASURED ATTACK RESULTS — populated from
//   integration/results/railway_20261208_162029/{results.csv,
//                                                scorecard_cyber.csv,
//                                                scorecard_safety.csv}
// Do NOT hand-edit individual slides to change these numbers. Edit this const and
// re-run the generator: every attack slide, count, scorecard and chart is derived
// from here.
//
// Row shape:
//   n          two-digit scenario id, as in the CSV
//   category   "cyber" | "safety" | "both"   (which scorecard(s) the row joins)
//   layers     space-separated applicable layers: net auth res opcmd safety mon
//   title      scenario title, from integration/run_all.sh META
//   prevented  "yes" | "no" | "n/a" | PENDING
//              "n/a" = no prevention column applies (detection-only layer, e.g. mon)
//   detected   "yes" | "no" | PENDING
//   ttd        seconds (number) or null
//   invariant  "I1".."I9" when the scenario produced invariant evidence, else "-"
//   rule       ElastAlert rule token that fired
//
// PENDING rows render as "measurement pending" and are excluded from every count.
// NEVER write a row the CSV does not contain.
// ============================================================================
const PENDING = "pending";

// ---- META: scenario id -> {category, layers, title, rule}, from integration/run_all.sh
const META = {
  "01":{category:"cyber", layers:"net",          rule:"S01",     title:"Direct corp->OT bypass"},
  "02":{category:"cyber", layers:"auth",         rule:"S02",     title:"SSH password brute force"},
  "03":{category:"cyber", layers:"auth",         rule:"S03",     title:"TOTP replay / guess"},
  "04":{category:"cyber", layers:"res",          rule:"S04",     title:"SOCKS pivot (ssh -D)"},
  "05":{category:"cyber", layers:"auth",         rule:"S05",     title:"SSH agent-forwarding hijack"},
  "06":{category:"cyber", layers:"auth",         rule:"S06",     title:"Stolen key / expired cert"},
  "07":{category:"cyber", layers:"auth",         rule:"S07",     title:"Vendor outside JIT window"},
  "08":{category:"cyber", layers:"net res",      rule:"S08",     title:"Modbus 502 from jump host"},
  "09":{category:"cyber", layers:"mon",          rule:"S09",     title:"Log deletion / tampering"},
  "10":{category:"cyber", layers:"auth",         rule:"S10",     title:"Guacamole web brute force"},
  "11":{category:"cyber", layers:"res",          rule:"S11",     title:"Tunnel after JIT window"},
  "12":{category:"both",  layers:"net opcmd",    rule:"RAILCMD", title:"Unauthorised signal command"},
  "13":{category:"both",  layers:"opcmd safety", rule:"RAILCMD", title:"Unauthorised route reservation"},
  "14":{category:"both",  layers:"opcmd safety", rule:"RAILILK", title:"Unauthorised switch command"},
  "15":{category:"cyber", layers:"net res",      rule:"S01",     title:"Access to the Interlocking Service"},
  "16":{category:"both",  layers:"net opcmd",    rule:"RAILCMD", title:"Unauthorised engineering-workstation access"},
  "17":{category:"safety",layers:"safety",       rule:"RAILILK", title:"Manipulated / inconsistent telemetry"},
  "18":{category:"safety",layers:"safety mon",   rule:"RAILHB",  title:"Railway comms loss / monitoring failure"},
};



const RESULTS_RUN = "railway_20261208_162029";

const ATTACK_RESULTS = ["01","02","03","04","05","06","07","08","09","10","11",
                        "12","13","14","15","16","17","18"].map(n => ({
  n, category: META[n].category, layers: META[n].layers, title: META[n].title,
  rule: META[n].rule, prevented: PENDING, detected: PENDING, ttd: null, invariant: PENDING,
  preventedLayers: null,
}));

// Read the measured rows at BUILD TIME, so re-running the generator always picks up
// the current CSV. A scenario with no CSV row stays PENDING and renders as
// "not measured" — it is never rendered as a result.
(function loadResults(){
  const fs = require("fs");
  const csv = path.join(__dirname, "..", "integration", "results", RESULTS_RUN, "results.csv");
  let txt;
  try { txt = fs.readFileSync(csv, "utf8"); }
  catch(e){ console.warn("WARN: no results.csv at " + csv + " — all rows render as NOT MEASURED"); return; }
  const lines = txt.split(/\r?\n/).filter(l => l.trim().length);
  const hdr = lines.shift().split(",");
  const ix = name => hdr.indexOf(name);
  const I_N=ix("scenario"), I_NET=ix("net_access_prevented"), I_AUTH=ix("auth_rejected"),
        I_RES=ix("resource_inaccessible"), I_CMD=ix("op_command_rejected"),
        I_DET=ix("detected"), I_TTD=ix("ttd_seconds"), I_INV=ix("invariant");
  let loaded = 0;
  lines.forEach(line => {
    const c = line.split(",");
    const n = (c[I_N]||"").trim();
    const row = ATTACK_RESULTS.find(r => r.n === n);
    if(!row) return;
    const cols = [c[I_NET], c[I_AUTH], c[I_RES], c[I_CMD]].map(v => (v||"").trim());
    const applicable = cols.filter(v => v === "yes" || v === "no");
    // Scenario 09 has no preventive layer by design: every prevention column is "-".
    // That is "n/a", NOT a prevention failure — the control is that the evidence had
    // already left the host over the read-only path, so the deletion changes nothing.
    row.prevented = applicable.length === 0 ? "n/a"
                  : (applicable.every(v => v === "yes") ? "yes" : "no");
    row.preventedLayers = {net:cols[0], auth:cols[1], res:cols[2], opcmd:cols[3]};
    row.detected  = (c[I_DET]||"").trim() === "yes" ? "yes" : "no";
    const t = parseInt((c[I_TTD]||"").trim(), 10);
    row.ttd = isNaN(t) ? null : t;
    const inv = (c[I_INV]||"").trim();
    row.invariant = (inv && inv !== "-") ? inv : "-";
    loaded++;
  });
  console.log("LOADED " + loaded + " measured attack rows from " + RESULTS_RUN + "/results.csv");
})();

// ---- derivations: every attack number in the deck comes through these ----
const isPending   = r => r.prevented === PENDING || r.detected === PENDING;
const measured    = ATTACK_RESULTS.filter(r => !isPending(r));
const pendingRows = ATTACK_RESULTS.filter(isPending);
const cyberRows   = ATTACK_RESULTS.filter(r => r.category === "cyber"  || r.category === "both");
const safetyRows  = ATTACK_RESULTS.filter(r => r.category === "safety" || r.category === "both");

function countPrevented(rows){
  const applicable = rows.filter(r => !isPending(r) && r.prevented !== "n/a");
  return { yes: applicable.filter(r => r.prevented === "yes").length, of: applicable.length };
}
function countDetected(rows){
  const m = rows.filter(r => !isPending(r));
  return { yes: m.filter(r => r.detected === "yes").length, of: m.length };
}
function meanTtd(rows){
  const t = rows.filter(r => !isPending(r) && typeof r.ttd === "number").map(r => r.ttd);
  return t.length ? Math.round(t.reduce((a,b)=>a+b,0) / t.length) : null;
}
const CY_PREV = countPrevented(cyberRows), CY_DET = countDetected(cyberRows);
const CY_MTTD = meanTtd(cyberRows);
const SF_PREV = countPrevented(safetyRows), SF_DET = countDetected(safetyRows);
const MEASURED_N = measured.length, PENDING_N = pendingRows.length;
// a short, honest sentence about completeness, used on several slides
const RUN_NOTE = PENDING_N === 0
  ? "All 18 scenarios executed; every figure below is measured."
  : MEASURED_N + " of " + ATTACK_RESULTS.length + " scenarios had completed when this deck was generated ("
    + ASOF + "). The remaining " + PENDING_N + " are shown as MEASUREMENT PENDING, never as a result.";

// ---- palette (hex, no #) ----
const NAVY="0F2A4A", NAVY2="0A1E38", INK="0C1B2E", WHITE="FFFFFF", ICE="EAF2FB",
      TEAL="1C7293", SEA="0E9594", GREEN="1E9E57", AMBER="E08A1E", RED="CF4949",
      SLATE="5E7693", CARD="F3F7FC", LINE="D7E3F0", GOLD="F2C14E";
const HEAD="Cambria", BODY="Calibri";
const SHOTS = path.join(__dirname, "screenshots");   // always relative to this file

let p;          // the pptxgen instance for the variant currently being built
let PAGE = 0;   // running slide number, so footers can never be hand-mis-numbered
let FIG  = 0;   // running figure number, likewise
const S = {};   // slide registry: name -> builder, emitted in ORDER's order
const NUM = {}; // name -> the slide number it was emitted at, filled during the build
                // so the running-order slide can cite real numbers instead of guesses

// ---- helpers ----
function footer(s, n){
  s.addText(PROJECT, {x:0.5,y:7.03,w:9,h:0.3,fontFace:BODY,fontSize:9,color:SLATE,align:"left",isTextBox:true,margin:0});
  s.addText(String(n), {x:12.5,y:7.03,w:0.5,h:0.3,fontFace:BODY,fontSize:10,color:SLATE,align:"right",isTextBox:true,margin:0});
}
function title(s, t){
  s.addText(t, {x:0.55,y:0.42,w:12.2,h:0.7,fontFace:HEAD,fontSize:30,bold:true,color:INK,align:"left",isTextBox:true,margin:0});
}
function card(s,x,y,w,h,fill){
  s.addShape(p.ShapeType.roundRect,{x,y,w,h,rectRadius:0.1,fill:{color:fill||CARD},line:{color:LINE,width:1},shadow:{type:"outer",color:"9AB0C6",blur:6,offset:2,angle:90,opacity:0.35}});
}
function dot(s,x,y,d,fill,txt){
  s.addShape(p.ShapeType.ellipse,{x,y,w:d,h:d,fill:{color:fill}});
  if(txt) s.addText(txt,{x,y,w:d,h:d,fontFace:HEAD,fontSize:d>0.5?16:12,bold:true,color:WHITE,align:"center",valign:"middle",isTextBox:true,margin:0});
}
// a light slide with a title and an auto-numbered footer
function light(t){ const s=p.addSlide(); s.background={color:WHITE}; PAGE++; title(s,t); footer(s,PAGE); return s; }
// a dark slide (no footer, matching the original deck)
function dark(){ const s=p.addSlide(); s.background={color:NAVY}; PAGE++; return s; }
// A section divider, so a seventy-slide deck still navigates. The 13 required sections
// each get one, titled in the exact required wording, so the structure is visible.
function divider(kicker, t, sub){
  const s=dark();
  s.addShape(p.ShapeType.rect,{x:0,y:3.0,w:0.35,h:1.5,fill:{color:GOLD}});
  s.addText(kicker,{x:0.9,y:2.55,w:11.5,h:0.35,fontFace:BODY,fontSize:13,bold:true,color:GOLD,charSpacing:3,isTextBox:true,margin:0});
  s.addText(t,{x:0.9,y:2.9,w:11.5,h:1.0,fontFace:HEAD,fontSize:(t.length>34?30:38),bold:true,color:WHITE,isTextBox:true,margin:0});
  if(sub) s.addText(sub,{x:0.9,y:3.98,w:11.5,h:0.6,fontFace:BODY,fontSize:15,italic:true,color:ICE,isTextBox:true,margin:0});
  s.addText(String(PAGE),{x:12.5,y:7.03,w:0.5,h:0.3,fontFace:BODY,fontSize:10,color:"5A7390",align:"right",isTextBox:true,margin:0});
  return s;
}
// ---- figure helpers ------------------------------------------------------
// Every screenshot in submission/screenshots/ is 1440x900 (aspect 1.600), verified
// with struct on the PNG IHDR chunk. The two layouts below keep that exact ratio,
// so nothing is ever stretched, and both are sized to be legible at projection size.
const AR = 1440/900;
// one full-width image (8.60 x 5.375) with a caption/annotation column beside it
function shotFull(s, file, capTitle, caption, bullets, badge){
  FIG++;
  const W=8.60, H=W/AR, X=0.6, Y=1.52;
  s.addShape(p.ShapeType.rect,{x:X-0.04,y:Y-0.04,w:W+0.08,h:H+0.08,fill:{color:LINE}});
  s.addImage({path:path.join(SHOTS,file), x:X, y:Y, w:W, h:H, sizing:{type:"contain",w:W,h:H}});
  s.addText("Figure "+FIG+" — "+capTitle,{x:X,y:Y+H+0.04,w:W,h:0.3,fontFace:BODY,fontSize:10.5,bold:true,color:INK,isTextBox:true,margin:0});
  s.addText("submission/screenshots/"+file,{x:X,y:Y+H+0.32,w:W,h:0.26,fontFace:"Courier New",fontSize:9,color:SLATE,isTextBox:true,margin:0});
  const PX=9.42, PW=3.33;
  card(s,PX,Y,PW,H,ICE);
  if(badge){ s.addShape(p.ShapeType.roundRect,{x:PX+0.2,y:Y+0.18,w:PW-0.4,h:0.4,rectRadius:0.07,fill:{color:badge[1]}});
    s.addText(badge[0],{x:PX+0.2,y:Y+0.18,w:PW-0.4,h:0.4,fontFace:BODY,fontSize:11,bold:true,color:WHITE,align:"center",valign:"middle",isTextBox:true,margin:0}); }
  s.addText(caption,{x:PX+0.22,y:Y+(badge?0.68:0.2),w:PW-0.44,h:1.5,fontFace:BODY,fontSize:11.5,color:"33465B",isTextBox:true,margin:0});
  if(bullets && bullets.length) s.addText(bullets.map(t=>({text:t,options:{bullet:{code:"2022",indent:12},color:"33465B",breakLine:true,paraSpaceAfter:5}})),
    {x:PX+0.22,y:Y+(badge?2.25:1.78),w:PW-0.44,h:H-(badge?2.45:1.98),fontFace:BODY,fontSize:10.5,isTextBox:true,margin:0});
  return s;
}
// two images side by side (6.00 x 3.75 each), with a caption under each
function shotPair(s, a, b, note){
  const W=6.00, H=W/AR, Y=1.55;
  [[0.55,a],[6.78,b]].forEach(([X,it])=>{ FIG++;
    s.addShape(p.ShapeType.rect,{x:X-0.04,y:Y-0.04,w:W+0.08,h:H+0.08,fill:{color:LINE}});
    s.addImage({path:path.join(SHOTS,it[0]), x:X, y:Y, w:W, h:H, sizing:{type:"contain",w:W,h:H}});
    s.addText("Figure "+FIG+" — "+it[1],{x:X,y:Y+H+0.06,w:W,h:0.3,fontFace:BODY,fontSize:11,bold:true,color:INK,isTextBox:true,margin:0});
    s.addText(it[2],{x:X,y:Y+H+0.36,w:W,h:0.85,fontFace:BODY,fontSize:11,color:"33465B",isTextBox:true,margin:0});
    s.addText("submission/screenshots/"+it[0],{x:X,y:Y+H+1.2,w:W,h:0.26,fontFace:"Courier New",fontSize:9,color:SLATE,isTextBox:true,margin:0});
  });
  if(note) s.addText(note,{x:0.55,y:6.72,w:12.23,h:0.32,fontFace:BODY,fontSize:11,italic:true,color:TEAL,isTextBox:true,margin:0});
  return s;
}

const team=[
  ["Ahmed Khaled Abdelhameed","231015066"],["Ali Ayman Abdelfattah","231006742"],
  ["Kareem Hisham Wahbah","231004558"],["Raghdah Ashraf Mohamed","231004784"],
  ["Khaled Saied Amer","231004839"],
];

// One cover variant only: AAST.
const VARIANTS = [
  { file:"OT_Gateway_Presentation_AAST.pptx",  kicker:"CYBER-PHYSICAL SECURITY  ·  COURSE PROJECT", cover:"aast" },
];

function buildDeck(V){
  p = new pptxgen();
  p.defineLayout({ name: "W", width: 13.333, height: 7.5 });
  p.layout = "W";
  p.author = "OT Gateway Team";
  p.title = PROJECT;
  p.subject = PROJECT + " — " + SUBTITLE;
  p.company = "Arab Academy for Science, Technology & Maritime Transport (AAST)";
  PAGE = 0; FIG = 0;

// ---- title : TITLE ----
S.title = function(){
  const s=dark();
  s.addShape(p.ShapeType.rect,{x:0,y:0,w:13.333,h:7.5,fill:{color:NAVY}});
  [["0E9594",10.4],["1C7293",11.3],["F2C14E",12.2]].forEach(([c,x])=>{
    s.addShape(p.ShapeType.roundRect,{x,y:0.5,w:0.6,h:0.6,rectRadius:0.08,fill:{color:c,transparency:55}});
  });
  s.addText(V.kicker,{x:0.9,y:1.35,w:11.5,h:0.4,fontFace:BODY,fontSize:14,bold:true,color:GOLD,charSpacing:3,isTextBox:true,margin:0});
  s.addText(PROJECT,{x:0.9,y:1.78,w:11.5,h:1.5,fontFace:HEAD,fontSize:42,bold:true,color:WHITE,isTextBox:true,margin:0,lineSpacingMultiple:0.95});
  s.addText(SUBTITLE,{x:0.9,y:3.28,w:11.5,h:0.42,fontFace:HEAD,fontSize:18,bold:true,color:GOLD,isTextBox:true,margin:0});
  s.addText("A software-only cyber-physical security lab: defend → attack → fix → measure",{x:0.9,y:3.78,w:11.5,h:0.45,fontFace:BODY,fontSize:16,italic:true,color:ICE,isTextBox:true,margin:0});
  s.addText("TEAM MEMBERS",{x:0.9,y:4.5,w:11.5,h:0.3,fontFace:BODY,fontSize:12,bold:true,color:GOLD,charSpacing:2,isTextBox:true,margin:0});
  team.forEach((m,i)=>{ const col=i<3?0.9:6.9; const row=i<3?i:i-3;
    s.addText([{text:m[0]+"  ",options:{color:WHITE}},{text:"("+m[1]+")",options:{color:"9DB4CC"}}],
      {x:col,y:4.85+row*0.33,w:5.9,h:0.32,fontFace:BODY,fontSize:13,isTextBox:true,margin:0}); });
  s.addText([{text:"Arab Academy for Science, Technology & Maritime Transport (AAST)",options:{color:WHITE}}],
    {x:0.9,y:5.82,w:11.5,h:0.32,fontFace:BODY,fontSize:13,bold:true,isTextBox:true,margin:0});
  s.addText("College of Computing and Technology  ·  Course: Cyber-Physical Security",
    {x:0.9,y:6.15,w:11.5,h:0.32,fontFace:BODY,fontSize:12.5,color:ICE,isTextBox:true,margin:0});
  s.addText([{text:"Supervised by:  ",options:{bold:true,color:GOLD}},
             {text:"Prof. Ammar Ibrahim    ·    Eng. Mahmoud Naqa",options:{color:WHITE}}],
    {x:0.9,y:6.5,w:11.5,h:0.32,fontFace:BODY,fontSize:12.5,isTextBox:true,margin:0});
  s.addText("Final  ·  "+ASOF+" — the railway environment is built and running: 4,712-line deterministic interlocking engine, 158 passing tests, 18-service stack, "+ATTACK_RESULTS.length+" attack scenarios executed.",
    {x:0.9,y:6.88,w:11.5,h:0.3,fontFace:BODY,fontSize:10.5,italic:true,color:"9DB4CC",isTextBox:true,margin:0});
};

// ---- agenda : AGENDA ----
S.agenda = function(){
  const s=light("Agenda — The Thirteen Required Sections");
  s.addText("The deck is organised in exactly the required order. Each section opens with a numbered divider slide carrying the heading below, so the structure can be followed from the screen.",
    {x:0.6,y:1.15,w:12.1,h:0.35,fontFace:BODY,fontSize:12.5,italic:true,color:SLATE,isTextBox:true,margin:0});
  const cols=[
    ["SECTIONS 01 – 05",GOLD,0.6,[
      ["01","Project Title and Team Members"],
      ["02","Introduction and Background"],
      ["03","Problem Statement and Motivation"],
      ["04","Project Aim and Objectives"],
      ["05","Literature Review / Related Work"]]],
    ["SECTIONS 06 – 09",TEAL,4.75,[
      ["06","System Requirements (Functional and Non-Functional)"],
      ["07","System Analysis and Design"],
      ["08","System Architecture and Diagrams"],
      ["09","Implementation and Technologies Used"]]],
    ["SECTIONS 10 – 13",SEA,8.9,[
      ["10","Testing and Evaluation"],
      ["11","Results and Discussion"],
      ["12","Conclusion and Future Work"],
      ["13","References"]]],
  ];
  cols.forEach(([h,c,x,items])=>{
    s.addText(h,{x,y:1.6,w:4.0,h:0.3,fontFace:BODY,fontSize:10.5,bold:true,color:c,charSpacing:1.5,isTextBox:true,margin:0});
    let y=2.0; items.forEach(it=>{ dot(s,x,y,0.44,c,it[0]);
      s.addText(it[1],{x:x+0.56,y:y-0.06,w:3.45,h:0.6,fontFace:BODY,fontSize:12,color:INK,valign:"middle",isTextBox:true,margin:0}); y+=0.86; });
  });
  card(s,0.6,6.1,12.1,0.95,ICE);
  s.addText([{text:"Two things to know before we start.  ",options:{bold:true,color:INK}},
             {text:"Every figure in this deck is measured — where a measurement does not exist, the slide says so in words. And the talk is timed to the 25–30 minute slot: the last slide is the presenter's running order, naming which slides are presented and which are held for questions.",options:{color:"33465B"}}],
    {x:0.85,y:6.2,w:11.6,h:0.8,fontFace:BODY,fontSize:11.5,isTextBox:true,margin:0});
};

// ---- removed: WHAT CHANGED ----

// ---- whyRailway : WHY RAILWAY ----
S.whyRailway = function(){
  const s=light("Why Railway — The Motivation");
  card(s,0.6,1.25,12.1,1.35,ICE);
  s.addText("The recognised risk scenario (ENISA, November 2021)",{x:0.9,y:1.38,w:11.5,h:0.35,fontFace:HEAD,fontSize:15,bold:true,color:INK,isTextBox:true,margin:0});
  s.addText([{text:"“Compromising a signalling system or automatic train control system, leading to a train accident.”  ",options:{italic:true,color:INK,bold:true}},
             {text:"ENISA names the affected assets as signalling, interlocking, tracks, trains and passengers. This is the project's reference threat, and the reason the protected process is now a signalling system.",options:{color:"33465B"}}],
    {x:0.9,y:1.72,w:11.5,h:0.8,fontFace:BODY,fontSize:12.5,isTextBox:true,margin:0});
  const rows=[
    [TEAL,"Cyber-physical, for real","A railway is the clearest case of a process where a wrong command has a physical consequence. Signals, points and track occupancy are the control surface."],
    [SEA,"The same boundary, a harder process","Engineers and suppliers still need remote access. What sits behind the gateway is now a safety-critical traffic-control system, not a pump."],
    [AMBER,"Two decisions, not one","Authentication answers “may you reach it?”. The interlocking answers “is this command safe?”. The project demonstrates both, separately."],
    [RED,"Supply chain and comms count too","Documented railway disruption has come through suppliers and weakly protected radio, not only through signalling itself."],
  ];
  let y=2.75;
  rows.forEach(r=>{ card(s,0.6,y,12.1,0.86);
    dot(s,0.85,y+0.2,0.46,r[0]);
    s.addText(r[1],{x:1.5,y:y+0.08,w:3.5,h:0.7,fontFace:HEAD,fontSize:14,bold:true,color:INK,valign:"middle",isTextBox:true,margin:0});
    s.addText(r[2],{x:5.1,y:y+0.08,w:7.4,h:0.7,fontFace:BODY,fontSize:12,color:"33465B",valign:"middle",isTextBox:true,margin:0});
    y+=0.96; });
  card(s,0.6,6.6,12.1,0.78,"3A2E12");
  s.addText([{text:"Honesty: ",options:{bold:true,color:GOLD}},
             {text:"there are documented railway cyber incidents and recognised risk scenarios, but ",options:{color:ICE}},
             {text:"no confirmed catastrophic train crash directly caused by a cyberattack",options:{bold:true,color:WHITE}},
             {text:" has been established publicly. This project is motivated by a recognised risk scenario, not by a claimed historical catastrophe.",options:{color:ICE}}],
    {x:0.85,y:6.68,w:11.6,h:0.62,fontFace:BODY,fontSize:11.5,isTextBox:true,margin:0});
};

// ---- incidents : INCIDENTS ----
S.incidents = function(){
  const s=light("Documented Incidents — And What They Do Not Show");
  s.addText("Four cases worth knowing. Each is described as what the public record actually supports — the caveats are part of the evidence, not a disclaimer bolted on.",
    {x:0.6,y:1.18,w:12.1,h:0.35,fontFace:BODY,fontSize:12.5,italic:true,color:SLATE,isTextBox:true,margin:0});
  const inc=[
    ["Łódź, Poland — 2008", AMBER,
     "A 14-year-old rebuilt a TV remote control to throw the track points on the city tram network. Four trams derailed and twelve people were injured; he was dealt with in juvenile court. Reported at the time by The Register and ITnews (January 2008) and discussed by Bruce Schneier — who noted the points were said to carry pressure sensors that should have refused to switch under a tram.",
     "A TRAM system, not a mainline railway signalling network — and the sensor detail is press reporting, not an official investigation. What survives the caveats is the shape of it: a points command issued from outside, and an interlock that did not refuse it. That is exactly our invariant I5."],
    ["Denmark — 2022 (“Digital Backpack 2”)", TEAL,
     "An incident involving a third-party supplier brought Danish railway operations to a standstill, per a European Union Agency for Railways presentation.",
     "Railways can be disrupted through supplier dependencies with no signal manipulation at all."],
    ["Poland — 2023 (radio-stop)", SEA,
     "Unauthorised radio-stop commands stopped trains across several regions. Reported by WIRED.",
     "Not a demonstrated compromise of signalling or interlocking. The operator stated the radio-stop system could not affect traffic-control devices and that passenger safety was not threatened. It shows the cost of weakly protected railway communications."],
    ["Iran — 2021", SLATE,
     "A cyberattack disrupted railway services; ENISA lists it in “Threat Landscape: Transport Sector” (March 2023), which covers January 2021 – October 2022.",
     "Publicly available evidence does not establish a collision or derailment."],
  ];
  let y=1.62;
  inc.forEach(r=>{ card(s,0.6,y,12.1,1.22);
    s.addShape(p.ShapeType.roundRect,{x:0.82,y:y+0.18,w:0.13,h:0.86,rectRadius:0.06,fill:{color:r[1]}});
    s.addText(r[0],{x:1.1,y:y+0.1,w:2.9,h:1.0,fontFace:HEAD,fontSize:13.5,bold:true,color:INK,valign:"middle",isTextBox:true,margin:0});
    s.addText(r[2],{x:4.1,y:y+0.12,w:4.4,h:1.0,fontFace:BODY,fontSize:10.5,color:"33465B",valign:"middle",isTextBox:true,margin:0});
    s.addText([{text:"Caveat — ",options:{bold:true,color:RED}},{text:r[3],options:{color:"33465B"}}],
      {x:8.65,y:y+0.12,w:3.85,h:1.0,fontFace:BODY,fontSize:10.5,valign:"middle",isTextBox:true,margin:0});
    y+=1.3; });
  s.addText("No confirmed catastrophic train crash directly caused by a cyberattack has been established publicly.  ·  Sources: ENISA, “Railway Cybersecurity: Good Practices in Cyber Risk Management” (Nov 2021); ENISA, “Threat Landscape: Transport Sector” (Mar 2023); WIRED (Poland 2023); EU Agency for Railways (Denmark 2022).",
    {x:0.6,y:6.85,w:12.1,h:0.35,fontFace:BODY,fontSize:10.5,italic:true,color:TEAL,isTextBox:true,margin:0});
};

// ---- environment : ENVIRONMENT ----
S.environment = function(){
  const s=light("The Railway Environment We Built");
  s.addText("Simulated Regional Railway — Coastal & Northern Lines.  One authoritative model: infra/railway/topology/network.json, read by both the engine and the browser map.",
    {x:0.6,y:1.2,w:12.1,h:0.35,fontFace:BODY,fontSize:13,italic:true,color:SLATE,isTextBox:true,margin:0});
  const stats=[["3","stations",TEAL],["2","lines",SEA],["16","track sections",TEAL],["4","point machines",SEA],
               ["13","signals",TEAL],["16","routes",SEA],["6","trains",TEAL],["4","comms zones",SEA]];
  stats.forEach((st,i)=>{ const cx=0.6+(i%4)*3.08; const cy=1.62+Math.floor(i/4)*1.32;
    card(s,cx,cy,2.9,1.18);
    s.addText(st[0],{x:cx,y:cy+0.1,w:2.9,h:0.62,fontFace:HEAD,fontSize:32,bold:true,color:st[2],align:"center",isTextBox:true,margin:0});
    s.addText(st[1],{x:cx,y:cy+0.74,w:2.9,h:0.35,fontFace:BODY,fontSize:12,color:"33465B",align:"center",isTextBox:true,margin:0}); });
  s.addText("Central Station  ·  Industrial Junction  ·  North Terminal     |     Coastal Line  ·  Northern Line",
    {x:0.6,y:4.3,w:12.1,h:0.32,fontFace:BODY,fontSize:12.5,bold:true,color:TEAL,align:"center",isTextBox:true,margin:0});
  card(s,0.6,4.7,5.9,1.55,ICE);
  s.addText("What makes it interesting",{x:0.85,y:4.82,w:5.4,h:0.32,fontFace:HEAD,fontSize:14,bold:true,color:INK,isTextBox:true,margin:0});
  s.addText([
    {text:"T_VIA “Harbour Viaduct” is a single-line section, 900 m. Opposing trains must contend for it, so it can never be granted to two routes at once.",options:{bullet:{code:"2022",indent:14},color:"33465B",breakLine:true,paraSpaceAfter:5}},
    {text:"Of the 120 possible route pairs, 31 conflict — the interlocking has real work to do.",options:{bullet:{code:"2022",indent:14},color:"33465B"}},
  ],{x:0.9,y:5.16,w:5.4,h:1.05,fontFace:BODY,fontSize:11.5,isTextBox:true,margin:0});
  card(s,6.8,4.7,5.9,1.55,WHITE);
  s.addText("Where it sits",{x:7.05,y:4.82,w:5.4,h:0.32,fontFace:HEAD,fontSize:14,bold:true,color:INK,isTextBox:true,margin:0});
  s.addText([{text:"Corporate IT  →  fw1  →  DMZ / Zero-Trust Gateway  →  fw2  →  Railway OT",options:{bold:true,color:NAVY}}],
    {x:7.05,y:5.2,w:5.4,h:0.5,fontFace:BODY,fontSize:12.5,isTextBox:true,margin:0});
  s.addText("Same chain, same two default-deny firewalls. Only the far end changed.",
    {x:7.05,y:5.7,w:5.4,h:0.45,fontFace:BODY,fontSize:11.5,italic:true,color:SLATE,isTextBox:true,margin:0});
  s.addText("Simulation names only — the topology describes no real railway location or equipment. No SIL, ETCS or CBTC compliance is claimed or implemented.",
    {x:0.6,y:6.4,w:12.1,h:0.35,fontFace:BODY,fontSize:11,italic:true,color:SLATE,isTextBox:true,margin:0});
};

// ---- twoLayers : TWO LAYERS ----
S.twoLayers = function(){
  const s=light("Two Layers: May You Reach It, Is It Safe");
  s.addText("The key idea of the whole project. Two independent decisions, taken by two independent components, reported on two separate scorecards.",
    {x:0.6,y:1.2,w:12.1,h:0.35,fontFace:BODY,fontSize:13,italic:true,color:SLATE,isTextBox:true,margin:0});
  card(s,0.6,1.62,5.9,2.5,WHITE);
  s.addShape(p.ShapeType.roundRect,{x:0.6,y:1.62,w:5.9,h:0.52,rectRadius:0.1,fill:{color:TEAL}});
  s.addText("LAYER 1 — SECURITY  (the gateway)",{x:0.6,y:1.64,w:5.9,h:0.48,fontFace:HEAD,fontSize:14,bold:true,color:WHITE,align:"center",valign:"middle",isTextBox:true,margin:0});
  s.addText("“May you reach the system at all?”",{x:0.6,y:2.2,w:5.9,h:0.35,fontFace:HEAD,fontSize:15,bold:true,color:INK,align:"center",isTextBox:true,margin:0});
  s.addText([
    "Networks, certificates, TOTP, JIT, per-user PermitOpen, firewalls, SIEM",
    "CA-signed certificate, then TOTP — ANDed, in order",
    "fw1/fw2 default deny; JIT window + session reaper",
    "Outcome: the connection exists, or it never happens",
  ].map(t=>({text:t,options:{bullet:{code:"2022",indent:14},color:"33465B",breakLine:true,paraSpaceAfter:5}})),
    {x:0.95,y:2.6,w:5.3,h:1.45,fontFace:BODY,fontSize:12,isTextBox:true,margin:0});
  card(s,6.8,1.62,5.9,2.5,WHITE);
  s.addShape(p.ShapeType.roundRect,{x:6.8,y:1.62,w:5.9,h:0.52,rectRadius:0.1,fill:{color:SEA}});
  s.addText("LAYER 2 — SAFETY  (the interlocking)",{x:6.8,y:1.64,w:5.9,h:0.48,fontFace:HEAD,fontSize:14,bold:true,color:WHITE,align:"center",valign:"middle",isTextBox:true,margin:0});
  s.addText("“Is the command you sent safe?”",{x:6.8,y:2.2,w:5.9,h:0.35,fontFace:HEAD,fontSize:15,bold:true,color:INK,align:"center",isTextBox:true,margin:0});
  s.addText([
    "Decided by the interlocking engine, inside the OT zone",
    "Nine invariants I1–I9 checked on every command",
    "Every refusal names the invariant that produced it",
    "Outcome: APPROVED, or REJECTED with a reason",
  ].map(t=>({text:t,options:{bullet:{code:"2022",indent:14},color:"33465B",breakLine:true,paraSpaceAfter:5}})),
    {x:7.15,y:2.6,w:5.3,h:1.45,fontFace:BODY,fontSize:12,isTextBox:true,margin:0});
  card(s,0.6,4.3,12.1,1.1,NAVY);
  s.addText([{text:"A command can pass certificate + TOTP authentication and still be refused by the interlocking engine for violating a safety invariant.",options:{bold:true,color:GOLD}}],
    {x:0.9,y:4.42,w:11.5,h:0.4,fontFace:BODY,fontSize:15,isTextBox:true,margin:0});
  s.addText("Being allowed to connect is not permission to be unsafe. The gateway never evaluates safety; the interlocking never evaluates identity. Neither can cover for the other.",
    {x:0.9,y:4.82,w:11.5,h:0.5,fontFace:BODY,fontSize:13,color:ICE,isTextBox:true,margin:0});
  card(s,0.6,5.55,5.9,1.15,ICE);
  s.addText("Two scorecards, never merged",{x:0.85,y:5.65,w:5.4,h:0.32,fontFace:HEAD,fontSize:13.5,bold:true,color:INK,isTextBox:true,margin:0});
  s.addText("Every red-team result carries two dimensions: did security stop the connection, and did safety refuse the command. There is no single blended “defence” number — a blended score would hide exactly the case we care about.",
    {x:0.85,y:5.98,w:5.5,h:0.65,fontFace:BODY,fontSize:11,color:"33465B",isTextBox:true,margin:0});
  card(s,6.8,5.55,5.9,1.15,WHITE);
  s.addText("What a refusal looks like on the wire",{x:7.05,y:5.65,w:5.4,h:0.32,fontFace:HEAD,fontSize:13.5,bold:true,color:INK,isTextBox:true,margin:0});
  s.addText("HTTP 409 + the verdict object: decision REJECTED, invariant “I3”, reasons[0] “section T_IJN_P2 is OCCUPIED by TR2001”. A 409 is a successful safety refusal, not a server error.",
    {x:7.05,y:5.98,w:5.5,h:0.65,fontFace:"Courier New",fontSize:10.5,color:"33465B",isTextBox:true,margin:0});
  s.addText("The in-application role header (X-OT-Role) demonstrates least privilege inside the OT app. It is NOT the security boundary — PermitOpen, the firewalls and the certificates are.",
    {x:0.6,y:6.78,w:12.1,h:0.32,fontFace:BODY,fontSize:11,italic:true,color:RED,isTextBox:true,margin:0});
};

// ---- invariants : INVARIANTS ----
S.invariants = function(){
  const s=light("Interlocking Invariants I1–I9");
  s.addText("Every rejection names the invariant that produced it. The same nine IDs appear in the API, the UI, the safety event log and the tests — so a refusal is always explainable.",
    {x:0.6,y:1.18,w:12.1,h:0.35,fontFace:BODY,fontSize:12.5,italic:true,color:SLATE,isTextBox:true,margin:0});
  const head=["ID","In plain language"].map(h=>({text:h,options:{bold:true,color:WHITE,fill:{color:NAVY},valign:"middle"}}));
  const inv=[
    ["I1","One train per exclusive section — two trains may never hold the same exclusive section at once."],
    ["I2","No conflicting routes at once — routes sharing an exclusive section, or demanding the same point in opposing positions, cannot both be reserved (31 of 120 pairs conflict)."],
    ["I3","No route over dirty track — a route may not be set if any section on it is OCCUPIED, BLOCKED or FAULT."],
    ["I4","Green means proven clear — no permissive aspect unless the route is LOCKED, every required point is detected in position and every section ahead is CLEAR."],
    ["I5","Locked points do not move — not while LOCKED_BY_ROUTE or claimed, and not while the section they protect is occupied."],
    ["I6","Release only behind the train — a route releases section by section, in route order, after the train has fully cleared each one; points unlock behind it."],
    ["I7","UNKNOWN is not CLEAR — unknown or stale safety state is treated as unsafe, never as clear track."],
    ["I8","Comms loss fails to the most restrictive state — signals to DARK, the train to COMMUNICATION_LOST at 0 km/h."],
    ["I9","Bad commands are rejected and audited — role, asset, enum and range checks; every rejection writes one safety-log record and one COMMAND_REJECTED event."],
  ];
  const body=inv.map((r,ri)=>[
    {text:r[0],options:{bold:true,color:WHITE,fill:{color:ri%3===0?TEAL:(ri%3===1?SEA:SLATE)},align:"center",valign:"middle"}},
    {text:r[1],options:{color:INK,valign:"middle",fill:{color:ri%2?WHITE:"F4F8FC"}}},
  ]);
  s.addTable([head].concat(body),{x:0.6,y:1.65,w:12.1,colW:[0.85,11.25],rowH:0.47,fontFace:BODY,fontSize:11.5,border:{type:"solid",color:LINE,pt:1},valign:"middle"});
  s.addText("I7 and I8 are the fail-safe pair: anything we cannot vouch for is unsafe, and losing contact is itself a reason to restrict. That is the railway habit of mind the project set out to learn.",
    {x:0.6,y:6.5,w:12.1,h:0.45,fontFace:BODY,fontSize:12,italic:true,color:TEAL,isTextBox:true,margin:0});
};

// ---- howProven : HOW EACH INVARIANT IS PROVEN (NEW) ----
S.howProven = function(){
  const s=light("How Each Invariant Is Proven");
  s.addText("Nine invariants, nine proving test classes. The evidence column is what the test actually asserts — not a restatement of the rule.",
    {x:0.6,y:1.16,w:12.1,h:0.32,fontFace:BODY,fontSize:12,italic:true,color:SLATE,isTextBox:true,margin:0});
  const head=["ID","What the test proves"].map(h=>({text:h,options:{bold:true,color:WHITE,fill:{color:NAVY},valign:"middle"}}));
  const rows=[
    ["I1","The refusal names the occupying train; no violation across 600 dispatched ticks."],
    ["I2","R_CST_CP2 is refused against a locked R_CP1_E over T_CEN_W; the conflict matrix is pinned at 120 pairs / 31 conflicting."],
    ["I3","Occupied, BLOCKED, FAULT and stuck-occupied track circuits all refuse."],
    ["I4","No permissive aspect without a LOCKED route and detected points; a COMMS_LOST signal cannot be cleared."],
    ["I5","A claimed or route-locked point refuses to move, and refuses under a train in its throat section."],
    ["I6","Sections release in route order, never under the train; points unlock behind it."],
    ["I7","A route over an UNKNOWN circuit is refused, and I7 short-circuits before I3 — the verdict's checked list is exactly [\"I7\"]."],
    ["I8","A train goes to COMMUNICATION_LOST at 0 km/h and its signal to DARK; whole comms zones can darken together."],
    ["I9","Role, asset-existence, enum and range checks; every rejection writes exactly one safety-log record plus one COMMAND_REJECTED event."],
  ];
  const body=rows.map((r,ri)=>[
    {text:r[0],options:{bold:true,color:WHITE,fill:{color:ri%3===0?TEAL:(ri%3===1?SEA:SLATE)},align:"center",valign:"middle"}},
    {text:r[1],options:{color:INK,valign:"middle",fill:{color:ri%2?WHITE:"F4F8FC"}}},
  ]);
  s.addTable([head].concat(body),{x:0.6,y:1.6,w:12.1,colW:[0.8,11.3],rowH:0.46,fontFace:BODY,fontSize:11.5,border:{type:"solid",color:LINE,pt:1},valign:"middle"});
  card(s,0.6,6.0,12.1,0.95,ICE);
  s.addText([{text:"A test that re-checks all nine invariants on every tick, for 200 ticks, in each of the ten simulation scenarios. ",options:{bold:true,color:INK}},
             {text:"The invariants are not checked once at the moment of a command — they are checked continuously, which is what makes the clean table on the results slides mean something.",options:{color:"33465B"}}],
    {x:0.85,y:6.12,w:11.6,h:0.75,fontFace:BODY,fontSize:12,isTextBox:true,margin:0});
};

// ---- i7Order : I7 ORDERING (NEW) ----
S.i7Order = function(){
  const s=light("Check Ordering Is Itself A Safety Property");
  s.addText("Two invariants can both refuse the same command. Which one answers matters, because the invariant named in the refusal is the explanation the signaller acts on.",
    {x:0.6,y:1.2,w:12.1,h:0.35,fontFace:BODY,fontSize:13,italic:true,color:SLATE,isTextBox:true,margin:0});
  card(s,0.6,1.7,5.9,2.6,WHITE);
  s.addText("The case",{x:0.85,y:1.82,w:5.4,h:0.35,fontFace:HEAD,fontSize:15,bold:true,color:TEAL,isTextBox:true,margin:0});
  s.addText("A route is requested over a track circuit whose state is UNKNOWN. Two invariants apply:\n\n   I3 — no route over dirty track\n   I7 — UNKNOWN is not CLEAR\n\nIf I3 answers first, the refusal reads “section occupied”, which is a claim the system cannot actually support: it does not know.",
    {x:0.85,y:2.2,w:5.5,h:2.0,fontFace:BODY,fontSize:12,color:"33465B",isTextBox:true,margin:0});
  card(s,6.8,1.7,5.9,2.6,ICE);
  s.addText("What the engine does",{x:7.05,y:1.82,w:5.4,h:0.35,fontFace:HEAD,fontSize:15,bold:true,color:SEA,isTextBox:true,margin:0});
  s.addText("I7 short-circuits. The verdict's checked list comes back as exactly:",
    {x:7.05,y:2.2,w:5.45,h:0.4,fontFace:BODY,fontSize:12,color:"33465B",isTextBox:true,margin:0});
  s.addShape(p.ShapeType.roundRect,{x:7.05,y:2.62,w:5.45,h:0.5,rectRadius:0.06,fill:{color:NAVY}});
  s.addText("checked == [\"I7\"]",{x:7.15,y:2.66,w:5.25,h:0.42,fontFace:"Courier New",fontSize:14,bold:true,color:GOLD,valign:"middle",isTextBox:true,margin:0});
  s.addText("Not [\"I3\",\"I7\"]. The engine stops at the first invariant that can honestly answer, and the test asserts the exact list — so the ordering cannot silently regress.",
    {x:7.05,y:3.2,w:5.45,h:1.0,fontFace:BODY,fontSize:12,color:"33465B",isTextBox:true,margin:0});
  card(s,0.6,4.5,12.1,1.15,NAVY);
  s.addText([{text:"The same lesson, found the hard way: ",options:{bold:true,color:GOLD}},
             {text:"an earlier version of the detector called correct protection behaviour an attack, because it assumed an ordering the system did not guarantee. The fix was to test the ordering, not to document it.",options:{color:WHITE}}],
    {x:0.9,y:4.62,w:11.5,h:0.9,fontFace:BODY,fontSize:13,isTextBox:true,margin:0});
  card(s,0.6,5.85,12.1,1.05,ICE);
  s.addText("Why a reviewer should care",{x:0.85,y:5.95,w:5.4,h:0.3,fontFace:HEAD,fontSize:13.5,bold:true,color:INK,isTextBox:true,margin:0});
  s.addText("“Refused” is not a sufficient answer from a safety system. A signaller needs to know whether the track is dirty or whether the system has lost sight of it, because those demand different actions. Naming the right invariant is the difference.",
    {x:0.85,y:6.26,w:11.6,h:0.6,fontFace:BODY,fontSize:12,color:"33465B",isTextBox:true,margin:0});
};

// ---- services : SERVICE MIGRATION ----
S.services = function(){
  const s=light("Service Migration — And Why The Firewall Barely Changed");
  const head=["Container","Address","Was","Became"].map(h=>({text:h,options:{bold:true,color:WHITE,fill:{color:NAVY},valign:"middle"}}));
  const rows=[
    ["hmi","10.10.3.10:1880","Node-RED tank dashboard","Railway OCC — the Operations Control Centre (static files + /api reverse proxy)"],
    ["plc","10.10.3.20:8080","tank_sim.py (Modbus + web)","SEC — Signalling Equipment Controller: the authoritative simulation engine + REST/SSE API"],
    ["rail-ilk","10.10.3.40:8080","(new)","Interlocking Monitoring Service — read-only safety state, engineer1 only"],
  ];
  const body=rows.map((r,ri)=>r.map((c,ci)=>({text:c,options:{color:ci<2?TEAL:INK,bold:ci<2,valign:"middle",fill:{color:ri%2?WHITE:"F4F8FC"},fontFace:ci===1?"Courier New":BODY}})));
  s.addTable([head].concat(body),{x:0.6,y:1.3,w:12.1,colW:[1.3,1.85,3.0,5.95],rowH:0.62,fontFace:BODY,fontSize:11.5,border:{type:"solid",color:LINE,pt:1},valign:"middle"});
  card(s,0.6,3.4,6.0,2.1,ICE);
  s.addText("Why no firewall edit was needed",{x:0.85,y:3.52,w:5.5,h:0.32,fontFace:HEAD,fontSize:14,bold:true,color:INK,isTextBox:true,margin:0});
  s.addText([
    {text:"hmi → plc is intra-zone: both sit on ot_net, on the same Docker bridge, so that traffic is switched by the bridge and never routed through fw2.",options:{bullet:{code:"2022",indent:14},color:"33465B",breakLine:true,paraSpaceAfter:5}},
    {text:"So the OCC proxies /api/* to plc:8080 while jumphost→.10:1880, jumphost→.20:8080 and guacamole→.10:1880 keep working exactly as before.",options:{bullet:{code:"2022",indent:14},color:"33465B",breakLine:true,paraSpaceAfter:5}},
    {text:"Reusing the two existing service slots is the whole reason this migration was cheap.",options:{bullet:{code:"2022",indent:14},color:"33465B"}},
  ],{x:0.9,y:3.88,w:5.5,h:1.55,fontFace:BODY,fontSize:11.5,isTextBox:true,margin:0});
  card(s,6.8,3.4,5.9,2.1,WHITE);
  s.addText("The two additive security changes",{x:7.05,y:3.52,w:5.4,h:0.32,fontFace:HEAD,fontSize:14,bold:true,color:RED,isTextBox:true,margin:0});
  s.addText("infra/fw/fw2.nft — one new least-privilege rule:",{x:7.05,y:3.86,w:5.4,h:0.3,fontFace:BODY,fontSize:11.5,color:"33465B",isTextBox:true,margin:0});
  s.addText("ip saddr 10.10.2.10 ip daddr 10.10.3.40\n  tcp dport 8080 ct state new accept",
    {x:7.05,y:4.14,w:5.45,h:0.6,fontFace:"Courier New",fontSize:10.5,color:NAVY,isTextBox:true,margin:0});
  s.addText("jumphost/sshd_config — Match User engineer1: PermitOpen gains 10.10.3.40:8080. That is the entire security-plane delta: one rule and one PermitOpen entry.",
    {x:7.05,y:4.76,w:5.45,h:0.62,fontFace:BODY,fontSize:11.5,color:"33465B",isTextBox:true,margin:0});
  card(s,0.6,5.65,12.1,0.95,NAVY);
  s.addText([{text:"operator1 and vendor1 deliberately got no access to .40.  ",options:{bold:true,color:GOLD}},
             {text:"A new resource means a new least-privilege decision, and that decision is testable: scenario 15 exists precisely to prove that reaching the interlocking service is refused for everyone except engineer1.",options:{color:WHITE}}],
    {x:0.9,y:5.78,w:11.5,h:0.72,fontFace:BODY,fontSize:13,isTextBox:true,margin:0});
  s.addText("Unchanged guarantees: policy drop on both firewalls · nothing published to the host · no OT service reachable from corp_net · OT may never initiate outbound · logs leave by read-only volume only.",
    {x:0.6,y:6.68,w:12.1,h:0.32,fontFace:BODY,fontSize:11,italic:true,color:SLATE,isTextBox:true,margin:0});
};

// ---- seam : 403 vs 409 (NEW) ----
S.seam = function(){
  const s=light("403 vs 409 — Where The Seam Shows In The Evidence");
  s.addText("Two status codes, two layers, structurally disjoint. This is how the two-layer claim stays falsifiable instead of rhetorical.",
    {x:0.6,y:1.2,w:12.1,h:0.35,fontFace:BODY,fontSize:13,italic:true,color:SLATE,isTextBox:true,margin:0});
  // 403 column
  card(s,0.6,1.7,5.9,3.1,WHITE);
  s.addShape(p.ShapeType.roundRect,{x:0.6,y:1.7,w:5.9,h:0.72,rectRadius:0.1,fill:{color:TEAL}});
  s.addText("403  ROLE_NOT_PERMITTED",{x:0.6,y:1.74,w:5.9,h:0.64,fontFace:"Courier New",fontSize:17,bold:true,color:WHITE,align:"center",valign:"middle",isTextBox:true,margin:0});
  s.addText("“The gateway / role layer refused you.”",{x:0.6,y:2.5,w:5.9,h:0.32,fontFace:HEAD,fontSize:14,bold:true,color:INK,align:"center",isTextBox:true,margin:0});
  s.addText([
    "You were never entitled to send this command.",
    "Produced by identity and authorisation, not by track state.",
    "Carries no invariant — there is nothing safety-related to say.",
    "Joins the CYBERSECURITY scorecard.",
  ].map(t=>({text:t,options:{bullet:{code:"2022",indent:14},color:"33465B",breakLine:true,paraSpaceAfter:6}})),
    {x:0.95,y:2.9,w:5.3,h:1.8,fontFace:BODY,fontSize:12,isTextBox:true,margin:0});
  // 409 column
  card(s,6.8,1.7,5.9,3.1,WHITE);
  s.addShape(p.ShapeType.roundRect,{x:6.8,y:1.7,w:5.9,h:0.72,rectRadius:0.1,fill:{color:SEA}});
  s.addText("409  REJECTED  I1–I9",{x:6.8,y:1.74,w:5.9,h:0.64,fontFace:"Courier New",fontSize:17,bold:true,color:WHITE,align:"center",valign:"middle",isTextBox:true,margin:0});
  s.addText("“The interlocking refused the command.”",{x:6.8,y:2.5,w:5.9,h:0.32,fontFace:HEAD,fontSize:14,bold:true,color:INK,align:"center",isTextBox:true,margin:0});
  s.addText([
    "You were entitled to ask. The answer is still no.",
    "Produced by track, route and point state — never by identity.",
    "Always names the invariant and gives a reason string.",
    "Joins the OPERATIONAL-SAFETY scorecard.",
  ].map(t=>({text:t,options:{bullet:{code:"2022",indent:14},color:"33465B",breakLine:true,paraSpaceAfter:6}})),
    {x:7.15,y:2.9,w:5.3,h:1.8,fontFace:BODY,fontSize:12,isTextBox:true,margin:0});
  s.addShape(p.ShapeType.line,{x:6.5,y:1.9,w:0,h:2.7,line:{color:RED,width:2.5,dashType:"dash"}});
  card(s,0.6,5.0,12.1,1.2,NAVY);
  s.addText([{text:"Disjoint by construction. ",options:{bold:true,color:GOLD}},
             {text:"A 403 can never carry an invariant; a 409 can never be produced by a role check. So any single log line, captured anywhere in the stack, tells you unambiguously which layer did the refusing — and the two scorecards can be built from the evidence rather than from our assertions about it.",options:{color:WHITE}}],
    {x:0.9,y:5.14,w:11.5,h:0.95,fontFace:BODY,fontSize:13.5,isTextBox:true,margin:0});
  card(s,0.6,6.35,12.1,0.72,ICE);
  s.addText([{text:"The failure mode this prevents:  ",options:{bold:true,color:RED}},
             {text:"a project that reports “18/18 defended” and cannot say whether the defence was authentication or safety logic. Merge the numbers and you lose the only interesting result — the authenticated user whose command was still refused.",options:{color:"33465B"}}],
    {x:0.85,y:6.44,w:11.6,h:0.56,fontFace:BODY,fontSize:11.5,isTextBox:true,margin:0});
};

// ---- realDecisions : REAL DECISIONS (NEW) ----
S.realDecisions = function(){
  const s=light("Real Interlocking Decisions, Captured Over HTTP");
  s.addText("Not from the unit tests — these were taken from the running stack through the OCC's /api proxy to the SEC, with the engine ticking.",
    {x:0.6,y:1.18,w:12.1,h:0.32,fontFace:BODY,fontSize:12.5,italic:true,color:SLATE,isTextBox:true,margin:0});
  const dec=[
    ["200","APPROVED",GREEN,"A route request the interlocking agrees to.",
     "checked: [\"I1\",\"I2\",\"I3\",\"I5\",\"I7\"]",
     "Five invariants were evaluated and all passed. An approval is as much evidence as a refusal: it shows the checks ran, rather than a default-allow path."],
    ["409","REJECTED  ·  I3",RED,"A route over track that is not clear.",
     "“section T_IJN_P2 is OCCUPIED by TR2001”",
     "The refusal names the section AND the occupying train. A signaller can act on that; “denied” would tell them nothing."],
    ["409","REJECTED  ·  I2",AMBER,"A route that conflicts with one already locked.",
     "“route R_NOR_IJP1 conflicts with R_CST_IJP1 (LOCKED) over section T_IJN_P1”",
     "Names both routes, the lock state and the shared section — the whole conflict, not just its existence."],
    ["403","ROLE_NOT_PERMITTED  ·  I9",TEAL,"A command from a role that may not send it.",
     "the gateway/role layer refused — no invariant evaluated",
     "Different code, different layer, different scorecard. This is the 403/409 seam in a single captured response."],
  ];
  let y=1.58;
  dec.forEach(d=>{ card(s,0.6,y,12.1,1.28);
    s.addShape(p.ShapeType.roundRect,{x:0.8,y:y+0.22,w:0.95,h:0.84,rectRadius:0.08,fill:{color:d[2]}});
    s.addText(d[0],{x:0.8,y:y+0.22,w:0.95,h:0.84,fontFace:HEAD,fontSize:22,bold:true,color:WHITE,align:"center",valign:"middle",isTextBox:true,margin:0});
    s.addText(d[1],{x:1.9,y:y+0.14,w:3.0,h:0.34,fontFace:HEAD,fontSize:13,bold:true,color:INK,isTextBox:true,margin:0});
    s.addText(d[3],{x:1.9,y:y+0.48,w:3.0,h:0.6,fontFace:BODY,fontSize:10.5,color:SLATE,isTextBox:true,margin:0});
    s.addShape(p.ShapeType.roundRect,{x:5.0,y:y+0.16,w:4.2,h:0.96,rectRadius:0.06,fill:{color:"F0F4F9"},line:{color:LINE,width:1}});
    s.addText(d[4],{x:5.1,y:y+0.2,w:4.0,h:0.88,fontFace:"Courier New",fontSize:9.5,color:NAVY,valign:"middle",isTextBox:true,margin:0});
    s.addText(d[5],{x:9.4,y:y+0.16,w:3.1,h:0.98,fontFace:BODY,fontSize:10,color:"33465B",valign:"middle",isTextBox:true,margin:0});
    y+=1.36; });
  s.addText("Also verified live on the same stack: GET /ilk/invariants returns source=sec-engine with all nine invariants PASS — the monitoring service reads the real engine, it does not keep its own copy of the truth.",
    {x:0.6,y:7.02,w:12.1,h:0.32,fontFace:BODY,fontSize:11,italic:true,color:TEAL,isTextBox:true,margin:0});
};

// ---- intro : INTRO ----
S.intro = function(){
  const s=light("Introduction & Background");
  const rows=[
    [TEAL,"OT / ICS","Operational Technology — the controllers, HMIs and sensors that run physical processes (power, water, factories, railway signalling)."],
    [SEA,"The need","Engineers and external vendors must access OT remotely for maintenance and support."],
    [AMBER,"The danger","OT devices are long-lived, rarely patched and speak protocols built without authentication or encryption. In railways, ENISA names signalling and interlocking among the assets at risk."],
    [RED,"The boundary","The gateway at the IT/OT boundary (Purdue Level 3.5) is where that remote access must be controlled."],
  ];
  let y=1.45;
  rows.forEach(r=>{ card(s,0.6,y,12.1,1.15);
    dot(s,0.9,y+0.33,0.5,r[0]);
    s.addText(r[1],{x:1.6,y:y+0.14,w:3.0,h:0.5,fontFace:HEAD,fontSize:18,bold:true,color:INK,isTextBox:true,margin:0});
    s.addText(r[2],{x:4.6,y:y+0.14,w:7.9,h:0.9,fontFace:BODY,fontSize:14,color:"33465B",valign:"middle",isTextBox:true,margin:0});
    y+=1.33;
  });
  s.addText("The protected process behind that boundary is now a simulated railway signalling and traffic-control system. The boundary itself is unchanged.",
    {x:0.6,y:6.85,w:12.1,h:0.32,fontFace:BODY,fontSize:12,italic:true,color:TEAL,isTextBox:true,margin:0});
};

// ---- problem : PROBLEM ----
S.problem = function(){
  const s=light("Problem Statement & Motivation");
  s.addText("Remote access is the #1 way attackers get into OT networks — and being let in is not the same as being safe.",{x:0.6,y:1.35,w:12.1,h:0.5,fontFace:HEAD,fontSize:20,bold:true,color:TEAL,isTextBox:true,margin:0});
  const stats=[["#1","entry vector into OT: remote access / stolen credentials",TEAL],
               ["0","authentication or encryption in legacy OT control protocols",RED],
               ["31/120","route pairs that conflict — an authenticated command can still be unsafe",AMBER]];
  let x=0.6; stats.forEach(st=>{ card(s,x,2.1,3.9,1.9);
    s.addText(st[0],{x:x,y:2.25,w:3.9,h:0.9,fontFace:HEAD,fontSize:st[0].length>3?34:48,bold:true,color:st[2],align:"center",isTextBox:true,margin:0});
    s.addText(st[1],{x:x+0.3,y:3.15,w:3.3,h:0.75,fontFace:BODY,fontSize:12.5,color:"33465B",align:"center",valign:"top",isTextBox:true,margin:0});
    x+=4.15; });
  card(s,0.6,4.3,12.1,2.35,ICE);
  s.addText("Why it matters",{x:0.9,y:4.5,w:11.5,h:0.4,fontFace:HEAD,fontSize:16,bold:true,color:INK,isTextBox:true,margin:0});
  const w=[
    "Real incidents in OT generally began with remote access or stolen credentials — the boundary is where the attack starts.",
    "ENISA (2021) defines the risk scenario “compromising a signalling system or automatic train control system, leading to a train accident”. No confirmed catastrophic train crash directly caused by a cyberattack has been established publicly: we are addressing a recognised risk, not a claimed catastrophe.",
    "NERC CIP-005 and IEC 62443-3-3 require an intermediate system with MFA for interactive remote access — exactly this gateway.",
  ];
  s.addText(w.map(t=>({text:t,options:{bullet:{code:"2022",indent:18},color:"33465B",breakLine:true,paraSpaceAfter:8}})),
    {x:0.95,y:4.95,w:11.4,h:1.6,fontFace:BODY,fontSize:13,isTextBox:true,margin:0});
};

// ---- aim : AIM ----
S.aim = function(){
  const s=light("Aim & Objectives");
  card(s,0.6,1.4,12.1,1.2,NAVY);
  s.addText("AIM",{x:0.9,y:1.55,w:1.5,h:0.4,fontFace:BODY,fontSize:12,bold:true,color:GOLD,charSpacing:2,isTextBox:true,margin:0});
  s.addText("Build the single, zero-trust secure remote-access gateway between IT and a simulated railway signalling network, then prove it by attacking it and measuring prevention and detection — while an independent interlocking engine decides, separately, whether each command is safe.",
    {x:0.9,y:1.88,w:11.5,h:0.65,fontFace:BODY,fontSize:14,color:WHITE,isTextBox:true,margin:0});
  const objs=[
    ["Segment the network into zones with two default-deny firewalls and prove traffic really passes through them.","done"],
    ["Enforce one login flow — a CA-signed certificate AND a TOTP code — with per-user least-privilege access.","done"],
    ["Provide just-in-time access with time-boxed certificates and a session reaper.","done"],
    ["Ship logs to a separate SIEM and detect every attack with one rule per scenario.","done"],
    ["Enforce safety independently of security: an interlocking engine that refuses an unsafe command even from an authenticated user, naming the invariant.","done"],
    ["Run the 11 gateway attacks plus 7 railway-specific scenarios, and score prevention, detection and safety refusal separately.","done"],
  ];
  let y=2.85;
  objs.forEach((o,i)=>{ dot(s,0.7,y,0.45,i===4?SEA:TEAL,String(i+1));
    s.addText(o[0],{x:1.35,y:y-0.05,w:10.0,h:0.6,fontFace:BODY,fontSize:13.5,color:INK,valign:"middle",isTextBox:true,margin:0});
    s.addShape(p.ShapeType.roundRect,{x:11.55,y:y+0.04,w:1.1,h:0.38,rectRadius:0.06,fill:{color:GREEN}});
    s.addText("ACHIEVED",{x:11.55,y:y+0.04,w:1.1,h:0.38,fontFace:BODY,fontSize:9,bold:true,color:WHITE,align:"center",valign:"middle",isTextBox:true,margin:0});
    y+=0.71; });
  s.addText("All six objectives were met and are evidenced later in this deck. The limitations slide states precisely where the achieved result is narrower than the objective as written.",
    {x:0.7,y:7.05,w:12.0,h:0.3,fontFace:BODY,fontSize:10.5,italic:true,color:SLATE,isTextBox:true,margin:0});
};

// ---- literature : LITERATURE ----
S.literature = function(){
  const s=light("Literature Review / Related Work");
  const cards=[
    ["NIST SP 800-207","Zero Trust Architecture — never trust by location; per-user, per-resource, time-limited, verified every session, monitored.",TEAL],
    ["IEC 62443-3-3","OT security system requirements — FR1 identification & authentication, FR5 restricted data flow (SR 1.1/1.2, 2.1, 5.1).",SEA],
    ["NERC CIP-005","Electronic Security Perimeter — requires an intermediate system + encryption + MFA for interactive remote access.",GOLD],
    ["ENISA (Nov 2021)","“Railway Cybersecurity: Good Practices in Cyber Risk Management” — the technical backbone for the railway risk scenario and its affected assets.",AMBER],
    ["ENISA (Mar 2023)","“Threat Landscape: Transport Sector”, covering Jan 2021 – Oct 2022 — the source for the Iran 2021 railway disruption.",SLATE],
    ["MITRE ATT&CK for ICS","Adversary techniques against industrial systems — the framework the attack scenarios are mapped to.",RED],
  ];
  let x=0.6,y=1.35;
  cards.forEach((c,i)=>{ const cx=x+(i%2)*6.15; const cy=y+Math.floor(i/2)*1.6;
    card(s,cx,cy,5.95,1.42);
    s.addShape(p.ShapeType.roundRect,{x:cx+0.25,y:cy+0.24,w:0.14,h:0.94,rectRadius:0.06,fill:{color:c[2]}});
    s.addText(c[0],{x:cx+0.55,y:cy+0.18,w:5.2,h:0.38,fontFace:HEAD,fontSize:15,bold:true,color:INK,isTextBox:true,margin:0});
    s.addText(c[1],{x:cx+0.55,y:cy+0.56,w:5.25,h:0.8,fontFace:BODY,fontSize:11.5,color:"33465B",isTextBox:true,margin:0});
  });
  s.addText("Our contribution: a basic SSH jump host extended into a full defend–attack–fix–measure lab — 4 zones + 2 firewalls, short-lived certificates, JIT, a central SIEM, 18 scored attacks, a fair comparison with a browser gateway (Apache Guacamole) — and a safety-critical protected process whose interlocking refuses unsafe commands independently of who is authenticated. The jump-host/bastion pattern itself is long established; the two-layer scoring is what is ours.",
    {x:0.6,y:6.2,w:12.1,h:0.8,fontFace:BODY,fontSize:12.5,italic:true,color:TEAL,isTextBox:true,margin:0});
};

// ---- reqGlance : REQUIREMENTS ----
S.reqGlance = function(){
  const s=light("System Requirements");
  s.addText("Functional",{x:0.6,y:1.3,w:6,h:0.4,fontFace:HEAD,fontSize:18,bold:true,color:TEAL,isTextBox:true,margin:0});
  const f=[
    "Only the gateway may bridge corp and OT; all else is dropped and logged.",
    "Login requires a CA-signed certificate AND a TOTP code; no passwords.",
    "Each user may forward only to their allowed port (PermitOpen).",
    "Vendor access is just-in-time; expired sessions are killed by a reaper.",
    "Every security event is shipped to a SIEM and raises an alert.",
    "An authenticated command that would violate a safety invariant is still refused, and the refusal names the invariant.",
    "Only engineer1 may reach the interlocking monitoring service on 10.10.3.40:8080.",
  ];
  s.addText(f.map(t=>({text:t,options:{bullet:{code:"2022",indent:16},color:INK,breakLine:true,paraSpaceAfter:8}})),
    {x:0.65,y:1.78,w:6.0,h:3.9,fontFace:BODY,fontSize:13,isTextBox:true,margin:0});
  s.addText("Non-Functional",{x:6.95,y:1.3,w:6,h:0.4,fontFace:HEAD,fontSize:18,bold:true,color:SEA,isTextBox:true,margin:0});
  const nf=[
    ["Security","default-deny, least privilege, air-gapped CA, read-only log path"],
    ["Reproducibility","every run from a clean docker compose up; software only"],
    ["Observability","positive proof — drop counters + packet captures, not “unreachable”"],
    ["Performance","detection measured per scenario; MTTD reported, not estimated"],
    ["Portability","all in Docker; no physical hardware"],
    ["Determinism","tick-based engine (TICK_MS = 500); no randomness anywhere in the core model"],
    ["Safety","nine interlocking invariants enforced; UNKNOWN is never read as CLEAR"],
    ["Honesty","no SIL / ETCS / CBTC claim; a placeholder is labelled as a placeholder"],
  ];
  let y=1.85;
  nf.forEach(r=>{ s.addText([{text:r[0]+"  ",options:{bold:true,color:INK}},{text:r[1],options:{color:"33465B"}}],
    {x:6.95,y:y,w:5.8,h:0.55,fontFace:BODY,fontSize:12.5,valign:"middle",isTextBox:true,margin:0}); y+=0.56; });
  s.addText("Each functional requirement maps to at least one executed attack scenario; the mapping is the attack tables later in this deck.",
    {x:0.65,y:6.3,w:12.0,h:0.32,fontFace:BODY,fontSize:11.5,italic:true,color:TEAL,isTextBox:true,margin:0});
};

// ---- design : DESIGN ----
S.design = function(){
  const s=light("System Analysis & Design — 6 Pillars");
  const pil=[
    ["1","Traffic really goes through the firewalls","Isolated zones; endpoints route via the firewall; blocking proven with drop counters.",TEAL],
    ["2","One login flow: certificate, then TOTP","Two independent factors, ANDed in order; no password ever works.",SEA],
    ["3","Just-in-time access, including open sessions","Air-gapped CA; certs valid only in the window; a reaper kills expired sessions.",GOLD],
    ["4","Logs leave before an attacker can touch them","Read-only one-way volumes to a separate SIEM; a heartbeat detects silence.",AMBER],
    ["5","Safety is decided separately from security","The interlocking engine can refuse an authenticated command; the gateway never judges safety.",RED],
    ["6","Safe, repeatable testing","Deterministic tick-based engine, no randomness in the core model; every run from a clean, tagged build.",SLATE],
  ];
  let y=1.38;
  pil.forEach(r=>{ card(s,0.6,y,12.1,0.87);
    dot(s,0.85,y+0.2,0.47,r[3],r[0]);
    s.addText(r[1],{x:1.5,y:y+0.08,w:5.4,h:0.7,fontFace:HEAD,fontSize:14,bold:true,color:INK,valign:"middle",isTextBox:true,margin:0});
    s.addText(r[2],{x:7.0,y:y+0.08,w:5.5,h:0.7,fontFace:BODY,fontSize:12,color:"33465B",valign:"middle",isTextBox:true,margin:0});
    y+=0.95; });
  s.addText("Pillars 1–4 and 6 are unchanged from the previous environment. Pillar 5 is what the railway process made possible — and is the strongest idea in the project.",
    {x:0.6,y:7.0,w:12.1,h:0.3,fontFace:BODY,fontSize:11,italic:true,color:TEAL,isTextBox:true,margin:0});
};

// ---- architecture : ARCHITECTURE ----
S.architecture = function(){
  const s=light("System Architecture");
  function zone(x,name,sub,items,col){
    card(s,x,1.45,3.55,2.5,WHITE);
    s.addShape(p.ShapeType.roundRect,{x:x,y:1.45,w:3.55,h:0.5,rectRadius:0.1,fill:{color:col}});
    s.addText(name,{x:x,y:1.47,w:3.55,h:0.46,fontFace:HEAD,fontSize:14,bold:true,color:WHITE,align:"center",valign:"middle",isTextBox:true,margin:0});
    s.addText(sub,{x:x,y:2.0,w:3.55,h:0.3,fontFace:BODY,fontSize:10,color:SLATE,align:"center",isTextBox:true,margin:0});
    s.addText(items.map(t=>({text:t,options:{bullet:{code:"2022",indent:12},breakLine:true,paraSpaceAfter:4}})),
      {x:x+0.3,y:2.35,w:3.0,h:1.55,fontFace:BODY,fontSize:11,color:INK,isTextBox:true,margin:0});
  }
  zone(0.55,"CORP  10.10.1.0/24","Information Technology",["corp-ws  .10","attacker  .66"],TEAL);
  zone(4.9,"DMZ  10.10.2.0/24","Zero-Trust Gateway (Level 3.5)",["jumphost  .10:22","guacamole  .20:8080"],SEA);
  zone(9.25,"RAILWAY OT  10.10.3.0/24","Signalling & traffic control",["OCC  .10:1880","SEC (signalling)  .20:8080","Interlocking  .40:8080"],"B5651B");
  function fw(x,label){ s.addShape(p.ShapeType.roundRect,{x,y:2.1,w:0.35,h:1.2,rectRadius:0.06,fill:{color:RED}});
    s.addText(label,{x:x-0.35,y:3.33,w:1.05,h:0.5,fontFace:BODY,fontSize:10,bold:true,color:RED,align:"center",isTextBox:true,margin:0});}
  fw(4.33,"fw1\nDROP"); fw(8.68,"fw2\nDROP");
  s.addShape(p.ShapeType.line,{x:4.1,y:2.6,w:0.55,h:0,line:{color:SLATE,width:1.5,endArrowType:"triangle",beginArrowType:"triangle"}});
  s.addShape(p.ShapeType.line,{x:8.45,y:2.6,w:0.55,h:0,line:{color:SLATE,width:1.5,endArrowType:"triangle",beginArrowType:"triangle"}});
  card(s,0.55,4.25,9.1,1.15,NAVY);
  s.addText("MONITORING  10.10.9.0/24",{x:0.8,y:4.38,w:5,h:0.35,fontFace:HEAD,fontSize:13,bold:true,color:GOLD,isTextBox:true,margin:0});
  s.addText("SIEM — Elasticsearch + Logstash + Kibana + ElastAlert2   ·   log-shipper (Filebeat, read-only)",
    {x:0.8,y:4.75,w:8.6,h:0.5,fontFace:BODY,fontSize:12,color:ICE,isTextBox:true,margin:0});
  card(s,9.9,4.25,2.8,1.15,"3A2E12");
  s.addText("CA (air-gapped)",{x:9.95,y:4.4,w:2.7,h:0.3,fontFace:HEAD,fontSize:12,bold:true,color:GOLD,align:"center",isTextBox:true,margin:0});
  s.addText("No network at all.\nSigns certificates; key never on the jump host.",{x:9.95,y:4.72,w:2.7,h:0.6,fontFace:BODY,fontSize:10.5,color:ICE,align:"center",isTextBox:true,margin:0});
  s.addText("corp_net, dmz_net and ot_net are all internal: true. Only fw1 & fw2 are multi-homed = the only paths between zones. Logs leave each box via READ-ONLY volumes to the SIEM; there is no network path into OT.",
    {x:0.55,y:5.6,w:12.15,h:0.45,fontFace:BODY,fontSize:12.5,italic:true,color:TEAL,isTextBox:true,margin:0});
  s.addText("The only change on this diagram is the contents of the right-hand box: three railway services instead of a tank HMI and a tank PLC. OCC→SEC is intra-zone and never crosses fw2.",
    {x:0.55,y:6.1,w:12.15,h:0.45,fontFace:BODY,fontSize:12.5,italic:true,color:SLATE,isTextBox:true,margin:0});
};

// ---- firewallAccounts : FIREWALL + ACCOUNTS ----
S.firewallAccounts = function(){
  const s=light("Firewall Policy & User Accounts");
  s.addText("Firewall policy (default DROP + log)",{x:0.6,y:1.3,w:6,h:0.35,fontFace:HEAD,fontSize:15,bold:true,color:RED,isTextBox:true,margin:0});
  const fwRows=[["fw1  corp↔dmz","corp → jumphost:22  ·  corp → guacamole:8080"],
    ["fw2  dmz↔ot","jumphost → OCC:1880  ·  jumphost → SEC:8080  ·  guac → OCC:1880"],
    ["fw2  added rule","jumphost → interlocking .40:8080  (the one additive change)"],
    ["Modbus 502","appears in NO allow rule → can never cross fw2"],
    ["OT egress","OT may never start an outbound connection (FW2-DROP-EGRESS)"]];
  const t1=fwRows.map((r,i)=>[{text:r[0],options:{bold:true,color:i===2?SEA:(i>2?RED:INK),fill:{color:ICE},valign:"middle"}},{text:r[1],options:{color:"33465B",valign:"middle"}}]);
  s.addTable(t1,{x:0.6,y:1.72,w:6.05,colW:[1.75,4.3],rowH:0.52,fontFace:BODY,fontSize:11,border:{type:"solid",color:LINE,pt:1},valign:"middle"});
  s.addText("User accounts (least privilege)",{x:6.95,y:1.3,w:6,h:0.35,fontFace:HEAD,fontSize:15,bold:true,color:TEAL,isTextBox:true,margin:0});
  const head=["User","May reach","Notes"].map(h=>({text:h,options:{bold:true,color:WHITE,fill:{color:NAVY}}}));
  const accRows=[["operator1","OCC :1880","no .40 — forward-only"],["engineer1","OCC + SEC + ilk .40","forward-only"],
    ["vendor1","SEC :8080 (read-only)","JIT 1 h · no .40"],["admin1","no OT forwarding","recorded shell"]];
  const t2=[head].concat(accRows.map(r=>r.map(c=>({text:c,options:{color:INK,valign:"middle"}}))));
  s.addTable(t2,{x:6.95,y:1.72,w:5.75,colW:[1.5,2.3,1.95],rowH:0.5,fontFace:BODY,fontSize:11,border:{type:"solid",color:LINE,pt:1},valign:"middle"});
  card(s,0.6,4.5,12.1,1.3,ICE);
  s.addText("Auth order",{x:0.85,y:4.6,w:3,h:0.35,fontFace:HEAD,fontSize:14,bold:true,color:INK,isTextBox:true,margin:0});
  s.addText([
    {text:"Stage 1 — publickey: ",options:{bold:true,color:TEAL}},{text:"the certificate must be CA-signed, not expired, not revoked, with a matching principal.   ",options:{color:"33465B"}},
    {text:"Stage 2 — PAM/TOTP: ",options:{bold:true,color:SEA}},{text:"the 6-digit code. Fail either stage and you are out. The factors are ANDed, in order.",options:{color:"33465B"}},
  ],{x:0.85,y:4.94,w:11.6,h:0.8,fontFace:BODY,fontSize:13,isTextBox:true,margin:0});
  card(s,0.6,5.95,12.1,0.9,NAVY);
  s.addText([{text:"And then there is a second gate. ",options:{bold:true,color:GOLD}},
             {text:"Passing both stages gets you a connection to the signalling API — not permission for the command you are about to send. The interlocking decides that, on its own, by invariant.",options:{color:WHITE}}],
    {x:0.85,y:6.06,w:11.6,h:0.7,fontFace:BODY,fontSize:12.5,isTextBox:true,margin:0});
};

// ---- implementation : IMPLEMENTATION ----
S.implementation = function(){
  const s=light("Implementation & Technologies Used");
  const groups=[
    ["Platform & network",TEAL,["Docker + Compose; 4 internal networks, IPv6 off","nftables firewalls + ulogd → NFLOG logs","18 compose services in the running stack"]],
    ["Identity & access",SEA,["OpenSSH CA certificates","google-authenticator (TOTP) via PAM","JIT signing + session reaper + fail2ban","tlog recorded admin shell"]],
    ["Railway OT services",GOLD,["SEC: Python 3.11, stdlib only (http.server + SSE)","OCC: vanilla ES modules + inline SVG, no build step","Interlocking monitor: read-only, exposes no POST","Guacamole (browser gateway, TOTP)"]],
    ["Detection (SIEM)",AMBER,["Elasticsearch + Logstash (grok)","Kibana dashboard","ElastAlert2 (one rule per scenario + heartbeat)","Filebeat read-only log-shipper"]],
  ];
  let i=0;
  groups.forEach(g=>{ const cx=0.6+(i%2)*6.15; const cy=1.45+Math.floor(i/2)*2.45;
    card(s,cx,cy,5.95,2.25);
    s.addShape(p.ShapeType.ellipse,{x:cx+0.3,y:cy+0.28,w:0.3,h:0.3,fill:{color:g[1]}});
    s.addText(g[0],{x:cx+0.75,y:cy+0.2,w:5.0,h:0.45,fontFace:HEAD,fontSize:16,bold:true,color:INK,valign:"middle",isTextBox:true,margin:0});
    s.addText(g[2].map(t=>({text:t,options:{bullet:{code:"2022",indent:12},color:"33465B",breakLine:true,paraSpaceAfter:5}})),
      {x:cx+0.35,y:cy+0.72,w:5.35,h:1.45,fontFace:BODY,fontSize:11.5,isTextBox:true,margin:0}); i++; });
  s.addText("No database, no message broker, no npm build step, no extra microservices — the contract forbids them, which is why the OT images stay tiny. No static mock data: every number on an OCC screen comes from the API, and a placeholder is labelled as one.",
    {x:0.6,y:6.45,w:12.1,h:0.5,fontFace:BODY,fontSize:12,italic:true,color:TEAL,isTextBox:true,margin:0});
};

// ---- engine : THE ENGINE (NEW) ----
S.engine = function(){
  const s=light("The Simulation Engine — What Was Actually Written");
  s.addText("infra/railway/sim/railsim/ — 4,712 lines across 10 modules, stdlib only. The interlocking is not a wrapper around a library; it is the project's own code.",
    {x:0.6,y:1.18,w:12.1,h:0.32,fontFace:BODY,fontSize:12.5,italic:true,color:SLATE,isTextBox:true,margin:0});
  const mods=[["engine.py",1492],["interlocking.py",637],["model.py",468],["routes.py",458],["trains.py",439],
              ["topology.py",421],["scenarios.py",421],["events.py",191],["alarms.py",166],["__init__.py",19]];
  s.addChart(p.ChartType.bar,[{name:"Lines",labels:mods.map(m=>m[0]),values:mods.map(m=>m[1])}],
    {x:0.6,y:1.6,w:6.5,h:4.6,barDir:"bar",chartColors:[TEAL],showTitle:false,
     showValue:true,dataLabelPosition:"outEnd",dataLabelColor:SLATE,dataLabelFontSize:9,dataLabelFontFace:BODY,
     showLegend:false,catAxisLabelColor:INK,catAxisLabelFontSize:10,catAxisLabelFontFace:"Courier New",
     valAxisHidden:true,valGridLine:{style:"none"},catGridLine:{style:"none"}});
  const notes=[
    [TEAL,"engine.py — 1,492 lines","The tick loop, the command surface, the REST/SSE state assembly and the safety log. One place where sim time advances: epoch + tick x 500 ms."],
    [SEA,"interlocking.py — 637 lines","All nine invariants, their ordering, and the verdict object. The narrowed I5 reading is documented at length here, in the code, not only in the report."],
    [AMBER,"topology.py + routes.py","Load network.json, derive the 120-pair conflict matrix, and compute signal authority from geometry (authorising_route())."],
    [SLATE,"tests/ — 1,868 lines, 9 files","test_interlocking.py is the largest at 529 lines. The suite is 40% of the size of the thing it tests."],
  ];
  let y=1.62;
  notes.forEach(n=>{ card(s,7.35,y,5.35,1.12,WHITE);
    s.addShape(p.ShapeType.roundRect,{x:7.55,y:y+0.18,w:0.12,h:0.76,rectRadius:0.05,fill:{color:n[0]}});
    s.addText(n[1],{x:7.8,y:y+0.1,w:4.75,h:0.3,fontFace:HEAD,fontSize:12.5,bold:true,color:INK,isTextBox:true,margin:0});
    s.addText(n[2],{x:7.8,y:y+0.4,w:4.8,h:0.66,fontFace:BODY,fontSize:10,color:"33465B",isTextBox:true,margin:0});
    y+=1.18; });
  s.addText("Stdlib-only imports are enforced by a test that walks the abstract syntax tree of every module — not by a convention anyone has to remember.",
    {x:0.6,y:6.35,w:12.1,h:0.32,fontFace:BODY,fontSize:11.5,italic:true,color:TEAL,isTextBox:true,margin:0});
};

// ---- determinism : DETERMINISM (NEW) ----
S.determinism = function(){
  const s=light("Determinism — And How It Is Enforced");
  s.addText("A safety argument you cannot reproduce is an anecdote. Determinism is therefore a tested property of the engine, not a design intention.",
    {x:0.6,y:1.2,w:12.1,h:0.35,fontFace:BODY,fontSize:13,italic:true,color:SLATE,isTextBox:true,margin:0});
  const stats=[["13","determinism tests",TEAL],["200","dispatched ticks compared",SEA],["500 ms","TICK_MS — the only clock",AMBER],["0","sources of randomness",GREEN]];
  stats.forEach((st,i)=>{ const cx=0.6+i*3.08; card(s,cx,1.62,2.9,1.18);
    s.addText(st[0],{x:cx,y:1.72,w:2.9,h:0.6,fontFace:HEAD,fontSize:st[0].length>3?24:32,bold:true,color:st[2],align:"center",valign:"middle",isTextBox:true,margin:0});
    s.addText(st[1],{x:cx,y:2.32,w:2.9,h:0.4,fontFace:BODY,fontSize:11.5,color:"33465B",align:"center",isTextBox:true,margin:0}); });
  card(s,0.6,3.0,5.9,2.4,ICE);
  s.addText("What is asserted",{x:0.85,y:3.12,w:5.4,h:0.32,fontFace:HEAD,fontSize:14,bold:true,color:INK,isTextBox:true,margin:0});
  s.addText([
    {text:"Two independent engines, 200 dispatched ticks each, serialise BYTE-IDENTICALLY.",options:{bullet:{code:"2022",indent:14},color:"33465B",breakLine:true,paraSpaceAfter:6}},
    {text:"100 ticks + 100 ticks equals 200 ticks — stepping is associative.",options:{bullet:{code:"2022",indent:14},color:"33465B",breakLine:true,paraSpaceAfter:6}},
    {text:"RESET produces a state equal to a freshly constructed engine.",options:{bullet:{code:"2022",indent:14},color:"33465B",breakLine:true,paraSpaceAfter:6}},
    {text:"Sim time is epoch + tick x 500 ms — the host clock is never consulted.",options:{bullet:{code:"2022",indent:14},color:"33465B"}},
  ],{x:0.9,y:3.48,w:5.5,h:1.85,fontFace:BODY,fontSize:11.5,isTextBox:true,margin:0});
  card(s,6.8,3.0,5.9,2.4,WHITE);
  s.addText("Enforced by AST, not by grep",{x:7.05,y:3.12,w:5.4,h:0.32,fontFace:HEAD,fontSize:14,bold:true,color:RED,isTextBox:true,margin:0});
  s.addText("A test parses every module in the package and walks its abstract syntax tree looking for:",
    {x:7.05,y:3.46,w:5.45,h:0.4,fontFace:BODY,fontSize:11.5,color:"33465B",isTextBox:true,margin:0});
  s.addShape(p.ShapeType.roundRect,{x:7.05,y:3.88,w:5.45,h:0.92,rectRadius:0.06,fill:{color:NAVY}});
  s.addText("random  ·  uuid  ·  secrets  ·  os.urandom\nhash(  ·  any host-clock call",
    {x:7.15,y:3.96,w:5.25,h:0.8,fontFace:"Courier New",fontSize:11,color:GOLD,valign:"middle",isTextBox:true,margin:0});
  s.addText("A text grep would be fooled by a comment, a string or a renamed import. The AST check is not: it sees the parsed program, which is what actually runs.",
    {x:7.05,y:4.88,w:5.45,h:0.5,fontFace:BODY,fontSize:11,color:"33465B",isTextBox:true,margin:0});
  card(s,0.6,5.6,12.1,1.25,NAVY);
  s.addText([{text:"Why this earns its place in a security deck.  ",options:{bold:true,color:GOLD}},
             {text:"An attack result is only evidence if the defender's state was the same both times. Because the engine is deterministic and the test proves it, a railway attack scenario can be re-run by a reviewer and produce the same refusal, naming the same invariant, at the same tick. Reproducibility is a security property here, not a tidiness one.",options:{color:WHITE}}],
    {x:0.9,y:5.72,w:11.5,h:1.0,fontFace:BODY,fontSize:13,isTextBox:true,margin:0});
};

// ---- testSuite : TEST SUITE (NEW) ----
S.testSuite = function(){
  const s=light("The Engine Test Suite — 158 Tests, 0 Failures");
  s.addText("Run twice, from a clean checkout, immediately before this deck was generated.",
    {x:0.6,y:1.18,w:12.1,h:0.32,fontFace:BODY,fontSize:12.5,italic:true,color:SLATE,isTextBox:true,margin:0});
  // the real console output
  s.addShape(p.ShapeType.roundRect,{x:0.6,y:1.58,w:6.3,h:1.72,rectRadius:0.08,fill:{color:"0A1E38"}});
  s.addText("D:\\CPS-railway\\infra\\railway\\sim> python -m unittest\n\nRan 158 tests in 57.894s\n\nOK",
    {x:0.85,y:1.7,w:5.9,h:1.5,fontFace:"Courier New",fontSize:12,color:"7FE3A0",isTextBox:true,margin:0,lineSpacingMultiple:1.1});
  const stats=[["158","tests",GREEN],["0","failures",GREEN],["0","errors",GREEN],["0","skipped",GREEN]];
  stats.forEach((st,i)=>{ const cx=7.15+(i%2)*2.82, cy=1.58+Math.floor(i/2)*0.88;
    card(s,cx,cy,2.65,0.78,WHITE);
    s.addText(st[0],{x:cx+0.1,y:cy+0.08,w:1.0,h:0.6,fontFace:HEAD,fontSize:24,bold:true,color:st[2],align:"center",valign:"middle",isTextBox:true,margin:0});
    s.addText(st[1],{x:cx+1.15,y:cy+0.08,w:1.4,h:0.6,fontFace:BODY,fontSize:12,color:"33465B",valign:"middle",isTextBox:true,margin:0}); });
  s.addText("Six real defects the suite found — and the project fixed",{x:0.6,y:3.5,w:12.1,h:0.38,fontFace:HEAD,fontSize:17,bold:true,color:INK,isTextBox:true,margin:0});
  s.addText("This is the part worth reading. A green suite that never failed proves nothing about the tests; these six are the evidence that they did work.",
    {x:0.6,y:3.88,w:12.1,h:0.3,fontFace:BODY,fontSize:11.5,italic:true,color:SLATE,isTextBox:true,margin:0});
  const bugs=[
    ["A signal aspect went stale for one tick","The aspect lagged the state it was supposed to reflect — for 500 ms a signal could show something the interlocking no longer believed."],
    ["PAUSE / STOP did not actually stop a train","The command was accepted and the train kept moving. An accepted command that does nothing is worse than a refused one."],
    ["Safety records reached the SIEM mislabelled","The detection was raised, but against the wrong classification — so a reviewer tracing it would have followed the wrong thread."],
    ["Releases were not attributed to I6","Sections released correctly but the event did not name the invariant, so the audit trail could not show why."],
    ["Re-requesting a live route re-claimed it","An idempotency bug in route reservation: asking twice did more than asking once."],
    ["Four scenarios demonstrated the wrong invariant","SC03, SC04, SC05 and SC09 each refused for a real reason — but not the reason the scenario was written to exhibit."],
  ];
  let y=4.26;
  bugs.forEach((b,i)=>{ const cx=0.6+(i%2)*6.15, cy=y+Math.floor(i/2)*0.92;
    card(s,cx,cy,5.95,0.84,WHITE);
    dot(s,cx+0.2,cy+0.21,0.42,RED,String(i+1));
    s.addText(b[0],{x:cx+0.72,y:cy+0.06,w:5.1,h:0.28,fontFace:HEAD,fontSize:11.5,bold:true,color:INK,isTextBox:true,margin:0});
    s.addText(b[1],{x:cx+0.72,y:cy+0.33,w:5.1,h:0.48,fontFace:BODY,fontSize:9.5,color:"33465B",isTextBox:true,margin:0}); });
  s.addText("Engine tests run with the automatic signaller OFF, so each assertion is about a known tick. Determinism, the invariant sweeps and SC01 run with it ON — which is the service configuration.",
    {x:0.6,y:7.03,w:12.1,h:0.32,fontFace:BODY,fontSize:10.5,italic:true,color:TEAL,isTextBox:true,margin:0});
};

// ---- simScenarios : SCENARIOS SC01-SC10 (NEW) ----
S.simScenarios = function(){
  const s=light("The Ten Simulation Scenarios");
  s.addText("SC01–SC10 are the operating situations the engine must handle. Each is a fixture a reviewer can run; eight of the ten exist to exhibit one specific invariant.",
    {x:0.6,y:1.18,w:12.1,h:0.32,fontFace:BODY,fontSize:12.5,italic:true,color:SLATE,isTextBox:true,margin:0});
  const head=["ID","Scenario","Condition type","Exhibits"].map(h=>({text:h,options:{bold:true,color:WHITE,fill:{color:NAVY},valign:"middle"}}));
  const sc=[
    ["SC01","Normal running","NORMAL","—"],
    ["SC02","Train delay","TRAIN_DELAY","—"],
    ["SC03","Track occupancy fault","TRACK_OCCUPANCY_FAULT","I3"],
    ["SC04","Communication loss","COMMUNICATION_LOSS","I4"],
    ["SC05","Switch failure","SWITCH_FAILURE","I7"],
    ["SC06","Communication loss (second form)","COMMUNICATION_LOSS","I7"],
    ["SC07","Route conflict","ROUTE_CONFLICT","I2"],
    ["SC08","Interlocking rejection","INTERLOCKING_REJECTION","I9"],
    ["SC09","Sensor failure","SENSOR_FAILURE","I7"],
    ["SC10","Emergency simulation","EMERGENCY_SIMULATION","CRITICAL"],
  ];
  const body=sc.map((r,ri)=>r.map((c,ci)=>({text:c,options:{
    color:ci===0?WHITE:(ci===3&&c!=="—"?SEA:INK), bold:ci===0||ci===3,
    align:ci===0||ci===3?"center":"left", valign:"middle",
    fill:{color:ci===0?(ri%2?TEAL:SLATE):(ri%2?WHITE:"F4F8FC")},
    fontFace:ci===2?"Courier New":BODY}})));
  s.addTable([head].concat(body),{x:0.6,y:1.6,w:7.6,colW:[0.85,2.7,2.85,1.2],rowH:0.44,fontFace:BODY,fontSize:11,border:{type:"solid",color:LINE,pt:1},valign:"middle"});
  card(s,8.45,1.6,4.25,2.3,ICE);
  s.addText("The sweep that matters",{x:8.7,y:1.72,w:3.8,h:0.32,fontFace:HEAD,fontSize:14,bold:true,color:INK,isTextBox:true,margin:0});
  s.addText("One test re-checks all nine invariants on every tick, for 200 ticks, in each of these ten scenarios.\n\nThat is 90 invariant evaluations per tick per scenario — and the table stays clean through fault injection, comms loss and route conflict, not only through normal running.",
    {x:8.7,y:2.06,w:3.8,h:1.75,fontFace:BODY,fontSize:11,color:"33465B",isTextBox:true,margin:0});
  card(s,8.45,4.0,4.25,2.25,WHITE);
  s.addText("Why four were rewritten",{x:8.7,y:4.12,w:3.8,h:0.32,fontFace:HEAD,fontSize:14,bold:true,color:RED,isTextBox:true,margin:0});
  s.addText("SC03, SC04, SC05 and SC09 originally refused for a real but different reason than the one they were written to show.\n\nThey were corrected to exhibit the intended invariant. A scenario that refuses for the wrong reason still looks green — which is exactly why it had to be found by a test rather than by a demo.",
    {x:8.7,y:4.46,w:3.8,h:1.72,fontFace:BODY,fontSize:10.5,color:"33465B",isTextBox:true,margin:0});
  s.addText("SC10 raises a CRITICAL alarm rather than exhibiting a single invariant: the emergency path is about alarm escalation and the most restrictive state, not about one refusal.",
    {x:0.6,y:6.45,w:7.7,h:0.5,fontFace:BODY,fontSize:11,italic:true,color:TEAL,isTextBox:true,margin:0});
};

// ---- topology : TOPOLOGY (NEW) ----
S.topology = function(){
  const s=light("Topology & The Conflict Matrix");
  s.addText("infra/railway/topology/network.json is the single authoritative source. The engine and the browser map read the same file — there is no second copy to drift.",
    {x:0.6,y:1.18,w:12.1,h:0.32,fontFace:BODY,fontSize:12.5,italic:true,color:SLATE,isTextBox:true,margin:0});
  card(s,0.6,1.6,6.0,2.5,ICE);
  s.addText("The signature asset: T_VIA “Harbour Viaduct”",{x:0.85,y:1.72,w:5.5,h:0.34,fontFace:HEAD,fontSize:15,bold:true,color:SEA,isTextBox:true,margin:0});
  s.addText("900 m, single line. Two opposing trains must contend for it, and the interlocking can grant it to exactly one route at a time.\n\nIt is the one piece of geometry that makes the conflict matrix non-trivial: without a single-line section, most route pairs are independent and the interlocking has little to refuse.",
    {x:0.85,y:2.1,w:5.5,h:1.9,fontFace:BODY,fontSize:12,color:"33465B",isTextBox:true,margin:0});
  // conflict figure
  card(s,6.8,1.6,5.9,2.5,WHITE);
  s.addText("Route pairs",{x:7.05,y:1.72,w:5.4,h:0.34,fontFace:HEAD,fontSize:15,bold:true,color:INK,isTextBox:true,margin:0});
  s.addText("120",{x:7.05,y:2.1,w:2.3,h:0.75,fontFace:HEAD,fontSize:40,bold:true,color:SLATE,align:"center",isTextBox:true,margin:0});
  s.addText("possible pairs\nfrom 16 routes",{x:7.05,y:2.85,w:2.3,h:0.6,fontFace:BODY,fontSize:11,color:"33465B",align:"center",isTextBox:true,margin:0});
  s.addText("31",{x:9.6,y:2.1,w:2.3,h:0.75,fontFace:HEAD,fontSize:40,bold:true,color:RED,align:"center",isTextBox:true,margin:0});
  s.addText("conflict — and the\nmatrix is pinned by a test",{x:9.6,y:2.85,w:2.6,h:0.6,fontFace:BODY,fontSize:11,color:"33465B",align:"center",isTextBox:true,margin:0});
  s.addText("Pinning the count means a topology edit that quietly changes which routes conflict fails the suite instead of shipping.",
    {x:7.05,y:3.5,w:5.45,h:0.5,fontFace:BODY,fontSize:10.5,italic:true,color:SLATE,isTextBox:true,margin:0});
  const items=[
    [TEAL,"3 stations","Central Station, Industrial Junction, North Terminal"],
    [SEA,"2 lines","Coastal Line, Northern Line"],
    [AMBER,"16 sections · 4 point machines","The physical surface the invariants reason about"],
    [SLATE,"13 signals · 16 routes","network.json lists only ENTRY signals — see the next point"],
    [RED,"4 comms zones","So I8 can darken a whole zone, not only one signal"],
  ];
  let y=4.3;
  items.forEach(it=>{ card(s,0.6,y,6.0,0.52,WHITE);
    s.addShape(p.ShapeType.roundRect,{x:0.78,y:y+0.1,w:0.1,h:0.32,rectRadius:0.04,fill:{color:it[0]}});
    s.addText(it[1],{x:1.0,y:y+0.03,w:2.5,h:0.46,fontFace:HEAD,fontSize:11.5,bold:true,color:INK,valign:"middle",isTextBox:true,margin:0});
    s.addText(it[2],{x:3.5,y:y+0.03,w:3.0,h:0.46,fontFace:BODY,fontSize:9.5,color:"33465B",valign:"middle",isTextBox:true,margin:0});
    y+=0.58; });
  card(s,6.8,4.3,5.9,2.32,"3A2E12");
  s.addText("A design decision worth defending",{x:7.05,y:4.42,w:5.4,h:0.32,fontFace:HEAD,fontSize:14,bold:true,color:GOLD,isTextBox:true,margin:0});
  s.addText("network.json lists only entry signals. Signal authority is therefore DERIVED FROM GEOMETRY, by authorising_route().\n\nWithout that derivation an intermediate signal such as SG_NOR_1 could never clear at all — the topology simply does not say which route authorises it.\n\nThis is a real limitation of the data model, handled in code and stated on the limitations slide rather than hidden behind a working demo.",
    {x:7.05,y:4.78,w:5.45,h:1.8,fontFace:BODY,fontSize:10.5,color:ICE,isTextBox:true,margin:0});
};

// ---- occ : THE OCC (NEW) ----
S.occ = function(){
  const s=light("The OCC — Eleven Pages, No Build Step");
  s.addText("The Operations Control Centre is what a signaller actually looks at. It is also a deliberate argument about dependencies in an OT zone.",
    {x:0.6,y:1.18,w:12.1,h:0.32,fontFace:BODY,fontSize:12.5,italic:true,color:SLATE,isTextBox:true,margin:0});
  const pages=["Overview","Network","Trains","Stations","Signals","Tracks","Routes","Alarms","Timeline","Simulation Control","Security"];
  pages.forEach((pg,i)=>{ const cx=0.6+(i%6)*2.03, cy=1.58+Math.floor(i/6)*0.66;
    s.addShape(p.ShapeType.roundRect,{x:cx,y:cy,w:1.9,h:0.54,rectRadius:0.07,fill:{color:i%2?TEAL:SEA}});
    s.addText(pg,{x:cx,y:cy,w:1.9,h:0.54,fontFace:BODY,fontSize:10.5,bold:true,color:WHITE,align:"center",valign:"middle",isTextBox:true,margin:0}); });
  card(s,0.6,3.0,6.0,2.1,ICE);
  s.addText("What it is built from",{x:0.85,y:3.12,w:5.5,h:0.32,fontFace:HEAD,fontSize:14,bold:true,color:INK,isTextBox:true,margin:0});
  s.addText([
    {text:"Vanilla ES modules and inline SVG. No npm, no React, no bundler, no build step.",options:{bullet:{code:"2022",indent:14},color:"33465B",breakLine:true,paraSpaceAfter:5}},
    {text:"~7,700 lines of core plus ~4,750 lines of pages.",options:{bullet:{code:"2022",indent:14},color:"33465B",breakLine:true,paraSpaceAfter:5}},
    {text:"Live updates by Server-Sent Events — the browser never polls for state.",options:{bullet:{code:"2022",indent:14},color:"33465B",breakLine:true,paraSpaceAfter:5}},
    {text:"The Network page draws a live SVG schematic from the same network.json the engine reads.",options:{bullet:{code:"2022",indent:14},color:"33465B"}},
  ],{x:0.9,y:3.48,w:5.5,h:1.55,fontFace:BODY,fontSize:11.5,isTextBox:true,margin:0});
  card(s,6.8,3.0,5.9,2.1,WHITE);
  s.addText("Why that is a security argument",{x:7.05,y:3.12,w:5.4,h:0.32,fontFace:HEAD,fontSize:14,bold:true,color:RED,isTextBox:true,margin:0});
  s.addText("A front end with a package manager pulls a dependency tree into the OT zone, and a build step means the thing that runs is not the thing you read. Neither is acceptable behind an air gap you are trying to argue for.\n\nSo the OCC has no dependencies to audit and no build output to trust: the file served is the file written.",
    {x:7.05,y:3.48,w:5.45,h:1.55,fontFace:BODY,fontSize:11.5,color:"33465B",isTextBox:true,margin:0});
  card(s,0.6,5.25,12.1,1.0,NAVY);
  s.addText([{text:"Every number on every page comes from /api/v1/*.  ",options:{bold:true,color:GOLD}},
             {text:"There is no static mock data anywhere in the OCC, and anything that is a placeholder is labelled as one in the interface. That is a hard gate in the project's contract, not a preference — the eleven screenshots that follow are of a running system reading a live engine.",options:{color:WHITE}}],
    {x:0.9,y:5.38,w:11.5,h:0.78,fontFace:BODY,fontSize:13,isTextBox:true,margin:0});
  s.addText("The OCC reaches the SEC by an intra-zone reverse proxy (/api/* → plc:8080), which is why no firewall rule was needed for it.",
    {x:0.6,y:6.4,w:12.1,h:0.32,fontFace:BODY,fontSize:11.5,italic:true,color:TEAL,isTextBox:true,margin:0});
};

// ---- liveStack : LIVE STACK (NEW) ----
S.liveStack = function(){
  const s=light("The Live Stack — Verified Running");
  s.addText("Not a design diagram. This is the state of the lab when the evidence in this deck was captured.",
    {x:0.6,y:1.2,w:12.1,h:0.35,fontFace:BODY,fontSize:13,italic:true,color:SLATE,isTextBox:true,margin:0});
  const stats=[["3","railway images built",TEAL],["18","compose services up",SEA],["3","health-checked OT services",GREEN],["9/9","invariants PASS, live",AMBER]];
  stats.forEach((st,i)=>{ const cx=0.6+i*3.08; card(s,cx,1.62,2.9,1.25);
    s.addText(st[0],{x:cx,y:1.72,w:2.9,h:0.65,fontFace:HEAD,fontSize:st[0].length>2?26:34,bold:true,color:st[2],align:"center",valign:"middle",isTextBox:true,margin:0});
    s.addText(st[1],{x:cx+0.1,y:2.37,w:2.7,h:0.42,fontFace:BODY,fontSize:11,color:"33465B",align:"center",isTextBox:true,margin:0}); });
  const checks=[
    ["plc  (SEC API)","healthy",'GET /health  →  {"ok":true,"uptime_s":39,"tick":79}',"The engine is ticking: tick 79 at 39 s uptime is consistent with TICK_MS = 500."],
    ["hmi  (OCC)","healthy","GET /api/* proxied to SEC → same tick returned","Proves the intra-zone proxy works and both ends agree on sim time."],
    ["rail-ilk  (interlocking monitor)","healthy",'GET /ilk/invariants  →  source=sec-engine, all nine PASS',"source=sec-engine is the important field: the monitor reads the real engine rather than keeping its own copy of the truth."],
  ];
  let y=3.05;
  checks.forEach(c=>{ card(s,0.6,y,12.1,1.1,WHITE);
    s.addText(c[0],{x:0.85,y:y+0.1,w:2.7,h:0.42,fontFace:HEAD,fontSize:13,bold:true,color:INK,isTextBox:true,margin:0});
    s.addShape(p.ShapeType.roundRect,{x:0.85,y:y+0.56,w:1.3,h:0.36,rectRadius:0.06,fill:{color:GREEN}});
    s.addText(c[1],{x:0.85,y:y+0.56,w:1.3,h:0.36,fontFace:BODY,fontSize:10,bold:true,color:WHITE,align:"center",valign:"middle",isTextBox:true,margin:0});
    s.addShape(p.ShapeType.roundRect,{x:3.7,y:y+0.14,w:4.6,h:0.8,rectRadius:0.06,fill:{color:"F0F4F9"},line:{color:LINE,width:1}});
    s.addText(c[2],{x:3.8,y:y+0.18,w:4.4,h:0.72,fontFace:"Courier New",fontSize:9.5,color:NAVY,valign:"middle",isTextBox:true,margin:0});
    s.addText(c[3],{x:8.5,y:y+0.14,w:4.0,h:0.84,fontFace:BODY,fontSize:10,color:"33465B",valign:"middle",isTextBox:true,margin:0});
    y+=1.18; });
  card(s,0.6,6.6,12.1,0.74,ICE);
  s.addText([{text:"Retargeting cost two additive changes to the security plane:  ",options:{bold:true,color:INK}},
             {text:"one nftables rule in fw2 and the same target in engineer1's PermitOpen. Four networks, two policy-drop firewalls, SSH certs, TOTP, JIT, Guacamole, ELK and ElastAlert2 were untouched. That is the measure of how well the boundary was designed in the first place.",options:{color:"33465B"}}],
    {x:0.85,y:6.68,w:11.6,h:0.6,fontFace:BODY,fontSize:11.5,isTextBox:true,margin:0});
};

// ---- figOccOverview : FIGURES: OCC OVERVIEW ----
S.figOccOverview = function(){
  const s=light("The OCC — Overview");
  shotFull(s,"rail_occ_overview.png","Railway OCC, Overview page, live",
    "The signaller's landing page: fleet state, station occupancy and the current alarm picture, assembled entirely from /api/v1/* on a running engine.",
    ["Every tile is live — there is no static mock data in the OCC.",
     "Updates arrive by Server-Sent Events, not polling.",
     "Reached through the gateway: operator1 tunnels to 10.10.3.10:1880."],
    ["LIVE SYSTEM",GREEN]);
};

// ---- figNetwork : FIGURES: NETWORK ----
S.figNetwork = function(){
  const s=light("The OCC — Live Network Schematic");
  shotFull(s,"rail_occ_network.png","Network page: inline SVG schematic drawn from network.json",
    "The track diagram is generated from the same authoritative topology file the interlocking engine reads — not redrawn by hand.",
    ["16 track sections, 4 point machines, 13 signals.",
     "T_VIA “Harbour Viaduct” is the single-line section trains contend for.",
     "Inline SVG, no charting library, no build step.",
     "Section colour follows real occupancy state, including UNKNOWN."],
    ["EVIDENCES I1, I3",SEA]);
};

// ---- figTrainsStations : FIGURES: TRAINS + STATIONS ----
S.figTrainsStations = function(){
  const s=light("The OCC — Trains and Stations");
  shotPair(s,
    ["rail_occ_trains.png","Trains page",
     "Six trains with speed, position and state. Held trains publish Train.regulation_note — the reason is on screen, not hidden."],
    ["rail_occ_stations.png","Stations page",
     "Three stations with platform occupancy. Platform availability is what the gridlock-avoidance rule reasons about."],
    "Together these two pages are where the regulator's behaviour — including its known conservatism — is visible to the operator rather than buried in a log.");
};

// ---- figSignalsTracks : FIGURES: SIGNALS + TRACKS ----
S.figSignalsTracks = function(){
  const s=light("The OCC — Signals and Track Circuits");
  shotPair(s,
    ["rail_occ_signals.png","Signals page",
     "Thirteen signals and their aspects. I4 forbids a permissive aspect without a LOCKED route and detected points."],
    ["rail_occ_tracks.png","Tracks page",
     "Sixteen track circuits: CLEAR, OCCUPIED, BLOCKED, FAULT or UNKNOWN. I7 treats UNKNOWN as unsafe, never as clear."],
    "These two pages are the direct operator view of invariants I4 and I7 — the aspect you may show, and the state you are not allowed to assume.");
};

// ---- figRoutesAlarms : FIGURES: ROUTES + ALARMS ----
S.figRoutesAlarms = function(){
  const s=light("The OCC — Routes and Alarms");
  shotPair(s,
    ["rail_occ_routes.png","Routes page",
     "Sixteen routes with reservation state. Of 120 route pairs, 31 conflict; I2 refuses the second of any conflicting pair."],
    ["rail_occ_alarms.png","Alarms page",
     "Alarm list with severity. Over 8,000 dispatched ticks the only alarm raised was a LOW TRAIN_DELAY."],
    "The alarms page is also the honesty page: the one standing alarm in extended running is the regulator's conservatism, and it is reported rather than suppressed.");
};

// ---- figTimelineSim : FIGURES: TIMELINE + SIM ----
S.figTimelineSim = function(){
  const s=light("The OCC — Timeline and Simulation Control");
  shotPair(s,
    ["rail_occ_timeline.png","Timeline page",
     "The event stream in order: commands, verdicts, releases and alarms, each stamped with sim time (epoch + tick x 500 ms)."],
    ["rail_occ_simulation.png","Simulation Control page",
     "Scenario selection and tick control for SC01–SC10. Because the engine is deterministic, a reviewer gets the same run."],
    "The timeline is the audit trail an invariant refusal lands in: 409 + invariant + reason, in order, reproducible from the same tick.");
};

// ---- figSecurityPage : FIGURES: SECURITY PAGE ----
S.figSecurityPage = function(){
  const s=light("The OCC — Security Page");
  shotFull(s,"rail_occ_security.png","OCC Security page",
    "The OT application's own view of least privilege: which role is acting, and what that role is permitted to do inside the application.",
    ["Demonstrates in-application least privilege (X-OT-Role).",
     "NOT the security boundary — PermitOpen, the firewalls and the certificates are.",
     "A role refusal here returns 403, never 409: different layer, different scorecard."],
    ["LAYER 1 EVIDENCE",TEAL]);
};

// ---- figIlk : FIGURES: ILK INVARIANTS ----
S.figIlk = function(){
  const s=light("The Interlocking Monitoring Service");
  shotFull(s,"rail_ilk_invariants.png","GET /ilk/invariants — all nine invariants PASS, source=sec-engine",
    "The read-only safety view on 10.10.3.40:8080, reachable by engineer1 alone. This is the single most important figure in the deck.",
    ["source=sec-engine — the monitor reads the real engine; it does not keep its own copy of the truth.",
     "All nine invariants reported PASS on the running stack.",
     "Read-only: the service exposes no POST, so monitoring can never become control.",
     "operator1 and vendor1 cannot reach this at all — that is what scenario 15 tests."],
    ["EVIDENCES I1–I9",SEA]);
};

// ---- figSec : FIGURES: SEC HEALTH + STATE ----
S.figSec = function(){
  const s=light("The Signalling Equipment Controller (SEC)");
  shotPair(s,
    ["rail_sec_health.png","SEC /health",
     'The engine is alive and ticking: {"ok":true,"uptime_s":39,"tick":79} — consistent with TICK_MS = 500.'],
    ["rail_sec_state.png","SEC /state",
     "The full authoritative state object the OCC renders and the interlocking monitor reports on. One source, many views."],
    "The SEC is the authoritative simulation: Python 3.11, standard library only, http.server plus Server-Sent Events. No framework, no database, no broker.");
};

// ---- figKibana : FIGURES: KIBANA ----
S.figKibana = function(){
  const s=light("Detection — The SIEM");
  shotFull(s,"rail_kibana.png","Kibana, railway run — detections from the attack suite",
    "Logs leave every container by read-only volume to a separate monitoring network. ElastAlert2 carries one rule per scenario, plus a heartbeat rule.",
    ["Detection is scored per scenario, with a measured time to detect.",
     "The heartbeat rule is why scenario 09 is detected: deleting a log makes a source go silent, and silence itself raises an alert.",
     "There is no network path from OT into the SIEM — only a one-way volume."],
    ["LAYER 1 EVIDENCE",TEAL]);
};

// ---- figGuacFw : FIGURES: GUAC + FWPANEL ----
S.figGuacFw = function(){
  const s=light("The Gateway — Browser Access and Firewall Proof");
  shotPair(s,
    ["rail_guacamole.png","Apache Guacamole",
     "The alternative browser-based gateway, with its own TOTP. Kept so the SSH jump host can be compared against a clientless gateway."],
    ["rail_fwpanel.png","Firewall panel — drop counters",
     "Positive proof of segmentation: the drop counters move. “Unreachable” is not evidence; a counter incrementing on a named rule is."],
    "This is the distinction the project insists on: we do not show that a packet failed to arrive, we show the rule that refused it and the counter it incremented.");
};

// ---- figAttackConsole : FIGURES: ATTACK CONSOLE ----
S.figAttackConsole = function(){
  const s=light("The Attack Console");
  shotFull(s,"rail_attack_console.png","Attack console — the red-team runner",
    "All eighteen scenarios are driven from here, host-side. Each writes its own log, and the runner assembles the two scorecards from those logs.",
    ["One scenario, one log file, one row in results.csv — the evidence path is traceable end to end.",
     "The runner records prevention per applicable layer, detection, time to detect and (where relevant) the invariant named.",
     "The two scorecards are generated from the CSV, never typed by hand — including the ones in this deck."],
    ["18 SCENARIOS",AMBER]);
};

// ---- redTeam : RED TEAM OVERVIEW ----
S.redTeam = function(){
  const s=light("Red Team — Eleven Kept, Seven Added");
  card(s,0.6,1.25,5.9,1.6,ICE);
  s.addText("The 11 existing scenarios stayed valid",{x:0.85,y:1.37,w:5.4,h:0.32,fontFace:HEAD,fontSize:14,bold:true,color:TEAL,isTextBox:true,margin:0});
  s.addText("They test the gateway and authentication — firewall bypass, brute force, TOTP replay, pivoting, agent hijack, expired certificates, the JIT window, log deletion, the reaper. They were never coupled to the water tank, so the environment change left them untouched and they were re-run against the railway lab.",
    {x:0.85,y:1.72,w:5.5,h:1.05,fontFace:BODY,fontSize:11.5,color:"33465B",isTextBox:true,margin:0});
  card(s,6.8,1.25,5.9,1.6,WHITE);
  s.addText("Two reporting dimensions",{x:7.05,y:1.37,w:5.4,h:0.32,fontFace:HEAD,fontSize:14,bold:true,color:SEA,isTextBox:true,margin:0});
  s.addText("For every scenario the runner records (1) did the security layer stop the connection, and (2) did the safety layer refuse the command. Both are reported; they are never added together. Four scenarios (12, 13, 14, 16) appear on both scorecards because they cross the seam.",
    {x:7.05,y:1.72,w:5.45,h:1.05,fontFace:BODY,fontSize:11.5,color:"33465B",isTextBox:true,margin:0});
  s.addText("Seven railway-specific scenarios were added",{x:0.6,y:3.0,w:12.1,h:0.35,fontFace:HEAD,fontSize:16,bold:true,color:INK,isTextBox:true,margin:0});
  const head=["#","Scenario","What it must prove"].map(h=>({text:h,options:{bold:true,color:WHITE,fill:{color:NAVY},valign:"middle"}}));
  const rows=[
    ["12","Unauthorised signal command","A signal aspect cannot be forced without authorisation, and never to a permissive aspect against I4."],
    ["13","Unauthorised route reservation","A route request that conflicts with a reserved route is refused (I2)."],
    ["14","Unauthorised switch command","A point under a locked route or over an occupied section does not move (I5)."],
    ["15","Access to the interlocking service","Only engineer1 reaches 10.10.3.40:8080; operator1 and vendor1 are refused."],
    ["16","Engineering workstation access","Engineering-level API paths are not reachable from an operator's session."],
    ["17","Manipulated telemetry","Falsified or stale state is treated as UNKNOWN, not as CLEAR (I7)."],
    ["18","OT comms loss / monitoring failure","Loss of communication drives movements to their most restrictive state (I8) and is itself detected."],
  ];
  const body=rows.map((r,ri)=>r.map((c,ci)=>({text:c,options:{color:ci===0?RED:INK,bold:ci===0,valign:"middle",fill:{color:ri%2?WHITE:"F4F8FC"}}})));
  s.addTable([head].concat(body),{x:0.6,y:3.45,w:12.1,colW:[0.6,3.4,8.1],rowH:0.44,fontFace:BODY,fontSize:11,border:{type:"solid",color:LINE,pt:1},valign:"middle"});
  s.addText(RUN_NOTE,{x:0.6,y:6.72,w:12.1,h:0.35,fontFace:BODY,fontSize:11.5,italic:true,color:TEAL,isTextBox:true,margin:0});
};

// ---- gatewayAttacks : THE 11 GATEWAY ATTACKS ----
S.gatewayAttacks = function(){
  const s=light("The Eleven Gateway Attacks — Controls and Detections");
  s.addText("These eleven test the gateway and authentication. Each ran before (weak target — succeeds) and after (hardened — blocked). Prevention and detection are scored separately.",
    {x:0.6,y:1.2,w:12.1,h:0.42,fontFace:BODY,fontSize:12.5,italic:true,color:SLATE,isTextBox:true,margin:0});
  const head=["#","Attack","Control that stops it","Detected by"].map(h=>({text:h,options:{bold:true,color:WHITE,fill:{color:NAVY},valign:"middle"}}));
  const rows=[
    ["1","Direct corp→OT bypass","fw1/fw2 default deny","firewall drop, corp→OT"],
    ["2","SSH password brute force","cert+TOTP, no passwords, fail2ban",">5 failures/60s from one IP"],
    ["3","TOTP replay / guess","DISALLOW_REUSE + rate limit","repeated invalid codes"],
    ["4","SOCKS pivot (ssh -D)","AllowTcpForwarding local + PermitOpen","“refused port forward”"],
    ["5","SSH agent-forward hijack","AllowAgentForwarding no","/tmp/ssh-* watch"],
    ["6","Stolen key / expired cert","cert validity window","“Certificate invalid: expired”"],
    ["7","Vendor outside JIT window","JIT signing only in window","cert expired + no active grant"],
    ["8","Modbus 502 from jump host","fw2 allows only 1880/8080","FW2-DROP DPT=502"],
    ["9","Delete auth.log","logs shipped to SIEM in seconds","source silent → heartbeat"],
    ["10","Guacamole web brute force","Guacamole TOTP + lockout","repeated failed web logins"],
    ["11","Tunnel after JIT window","session reaper","JIT-REVOKE window_ended"],
  ];
  const body=rows.map(r=>r.map((c,ci)=>({text:c,options:{color:ci===0?TEAL:INK,bold:ci===0,valign:"middle",fill:{color:parseInt(r[0],10)%2?WHITE:"F4F8FC"}}})));
  s.addTable([head].concat(body),{x:0.6,y:1.72,w:12.1,colW:[0.5,3.0,4.4,4.2],rowH:0.4,fontFace:BODY,fontSize:11,border:{type:"solid",color:LINE,pt:1},valign:"middle"});
  card(s,0.6,6.25,12.1,0.82,"3A2E12");
  s.addText([{text:"Scenario 8 — read this carefully.  ",options:{bold:true,color:GOLD}},
             {text:"Port 502 appears in no fw2 allow rule, so the drop is real and the ruleset property holds. But retiring the water-tank PLC removed the lab's only Modbus service, so there is NO LIVE MODBUS LISTENER behind that rule. #8 proves a property of the fw2 ruleset, not the protection of a running industrial endpoint. This is written into the header comment of infra/fw/fw2.nft so nobody can read it the other way.",options:{color:ICE}}],
    {x:0.85,y:6.33,w:11.6,h:0.68,fontFace:BODY,fontSize:11,isTextBox:true,margin:0});
};

// ---- headline : HEADLINE RESULTS ----
S.headline = function(){
  const s=light("Results — Two Scorecards, Never Merged");
  const prevApplicable = ATTACK_RESULTS.filter(r=>!isPending(r) && r.prevented!=="n/a");
  const prevYes = prevApplicable.filter(r=>r.prevented==="yes").length;
  const detAll = ATTACK_RESULTS.filter(r=>!isPending(r));
  const detYes = detAll.filter(r=>r.detected==="yes").length;
  const ttds = detAll.filter(r=>typeof r.ttd==="number").map(r=>r.ttd);
  const mttd = ttds.length ? (ttds.reduce((a,b)=>a+b,0)/ttds.length) : null;
  const lo = ttds.length?Math.min.apply(null,ttds):null, hi = ttds.length?Math.max.apply(null,ttds):null;
  const stats=[
    [String(MEASURED_N),"scenarios executed",TEAL],
    [prevYes+"/"+prevApplicable.length,"prevented, where a preventive layer applies",GREEN],
    [detYes+"/"+detAll.length,"detected",GREEN],
    [(mttd===null?"—":mttd.toFixed(1)+" s"),"mean time to detect"+(lo!==null?"  (range "+lo+"–"+hi+" s)":""),SEA],
  ];
  stats.forEach((st,i)=>{ const cx=0.6+i*3.08; card(s,cx,1.3,2.9,1.6);
    s.addText(st[0],{x:cx,y:1.42,w:2.9,h:0.72,fontFace:HEAD,fontSize:st[0].length>5?22:30,bold:true,color:st[2],align:"center",valign:"middle",isTextBox:true,margin:0});
    s.addText(st[1],{x:cx+0.12,y:2.14,w:2.66,h:0.68,fontFace:BODY,fontSize:10.5,color:"33465B",align:"center",isTextBox:true,margin:0}); });
  // the two scorecards, side by side and visibly separate
  const cy=[cyberRows.filter(r=>!isPending(r)), safetyRows.filter(r=>!isPending(r))];
  card(s,0.6,3.05,5.9,2.0,WHITE);
  s.addShape(p.ShapeType.roundRect,{x:0.6,y:3.05,w:5.9,h:0.5,rectRadius:0.1,fill:{color:TEAL}});
  s.addText("CYBERSECURITY SCORECARD",{x:0.6,y:3.07,w:5.9,h:0.46,fontFace:HEAD,fontSize:13.5,bold:true,color:WHITE,align:"center",valign:"middle",isTextBox:true,margin:0});
  s.addText(cy[0].length+" scenarios  ·  detected "+cy[0].filter(r=>r.detected==="yes").length+"/"+cy[0].length,
    {x:0.6,y:3.62,w:5.9,h:0.34,fontFace:HEAD,fontSize:15,bold:true,color:INK,align:"center",isTextBox:true,margin:0});
  s.addText("Did the gateway stop the connection? Networks, certificates, TOTP, JIT, per-user PermitOpen, firewalls, SIEM. Layers scored: net · auth · res · mon.",
    {x:0.9,y:4.0,w:5.3,h:1.0,fontFace:BODY,fontSize:11.5,color:"33465B",align:"center",isTextBox:true,margin:0});
  card(s,6.8,3.05,5.9,2.0,WHITE);
  s.addShape(p.ShapeType.roundRect,{x:6.8,y:3.05,w:5.9,h:0.5,rectRadius:0.1,fill:{color:SEA}});
  s.addText("OPERATIONAL-SAFETY SCORECARD",{x:6.8,y:3.07,w:5.9,h:0.46,fontFace:HEAD,fontSize:13.5,bold:true,color:WHITE,align:"center",valign:"middle",isTextBox:true,margin:0});
  s.addText(cy[1].length+" scenarios  ·  command rejected "+cy[1].filter(r=>r.prevented==="yes").length+"/"+cy[1].length,
    {x:6.8,y:3.62,w:5.9,h:0.34,fontFace:HEAD,fontSize:15,bold:true,color:INK,align:"center",isTextBox:true,margin:0});
  s.addText("Did the interlocking refuse the command? Scenarios 12, 13, 14, 16, 17, 18. Four of them also appear on the cyber card, because they cross the seam between the layers.",
    {x:7.1,y:4.0,w:5.3,h:1.0,fontFace:BODY,fontSize:11.5,color:"33465B",align:"center",isTextBox:true,margin:0});
  s.addShape(p.ShapeType.line,{x:6.65,y:3.15,w:0,h:1.8,line:{color:RED,width:2.5,dashType:"dash"}});
  // scenario 09
  card(s,0.6,5.2,12.1,0.92,"3A2E12");
  s.addText([{text:"Why that is “"+prevYes+" of "+prevApplicable.length+"” and not “"+prevYes+" of "+MEASURED_N+"”.  ",options:{bold:true,color:GOLD}},
             {text:"Scenario 09 (log deletion) has NO PREVENTIVE LAYER BY DESIGN and is scored n/a, not as a miss. Nothing stops a root user truncating a file on their own host. The control is that the evidence had already left over the read-only one-way path, so the deletion changes nothing — and the resulting silence is itself detected by the heartbeat rule. It is a detection control, so it is scored as one.",options:{color:ICE}}],
    {x:0.85,y:5.28,w:11.6,h:0.78,fontFace:BODY,fontSize:11,isTextBox:true,margin:0});
  card(s,0.6,6.22,12.1,0.82,NAVY);
  s.addText([{text:"There is deliberately no combined number.  ",options:{bold:true,color:GOLD}},
             {text:"Adding "+cy[0].length+" cyber scenarios to "+cy[1].length+" safety scenarios would double-count the four that cross the seam and, worse, would hide the only result we actually care about: an authenticated, authorised user whose command the interlocking still refused.",options:{color:WHITE}}],
    {x:0.85,y:6.3,w:11.6,h:0.68,fontFace:BODY,fontSize:11.5,isTextBox:true,margin:0});
};

// ---- cyberCard : CYBER SCORECARD TABLE ----
S.cyberCard = function(){
  const s=light("Cybersecurity Scorecard — Per Scenario");
  s.addText("Generated from integration/results/"+RESULTS_RUN+"/results.csv at build time. A dash means the layer does not apply to that scenario; it is not a failure.",
    {x:0.6,y:1.16,w:12.1,h:0.32,fontFace:BODY,fontSize:11.5,italic:true,color:SLATE,isTextBox:true,margin:0});
  const head=["#","Scenario","net","auth","res","Detected","TTD","Rule"].map(h=>({text:h,options:{bold:true,color:WHITE,fill:{color:NAVY},valign:"middle",align:"center"}}));
  const cell=(v,ri)=>({text:(v==="yes"?"✓":(v==="no"?"✗":"–")),options:{
    bold:true,align:"center",valign:"middle",
    color:(v==="yes"?GREEN:(v==="no"?RED:SLATE)),
    fill:{color:ri%2?WHITE:"F4F8FC"}}});
  const body=cyberRows.map((r,ri)=>{
    const L=r.preventedLayers||{};
    const pend=isPending(r);
    const base={valign:"middle",fill:{color:ri%2?WHITE:"F4F8FC"}};
    if(pend) return [
      {text:r.n,options:Object.assign({},base,{bold:true,color:TEAL,align:"center"})},
      {text:r.title,options:Object.assign({},base,{color:INK})},
      {text:"NOT MEASURED",options:Object.assign({},base,{color:AMBER,bold:true,align:"center",colspan:6})},
    ];
    return [
      {text:r.n,options:Object.assign({},base,{bold:true,color:TEAL,align:"center"})},
      {text:r.title,options:Object.assign({},base,{color:INK})},
      cell(L.net,ri), cell(L.auth,ri), cell(L.res,ri),
      {text:(r.detected==="yes"?"✓ yes":"✗ no"),options:Object.assign({},base,{bold:true,align:"center",color:r.detected==="yes"?GREEN:RED})},
      {text:(r.ttd===null?"–":r.ttd+" s"),options:Object.assign({},base,{align:"center",color:INK})},
      {text:r.rule+"*",options:Object.assign({},base,{align:"center",color:SLATE,fontFace:"Courier New"})},
    ];
  });
  s.addTable([head].concat(body),{x:0.6,y:1.58,w:12.1,colW:[0.6,5.0,0.8,0.85,0.8,1.35,1.0,1.7],rowH:0.3,fontFace:BODY,fontSize:10.5,border:{type:"solid",color:LINE,pt:1},valign:"middle"});
  const cyM = cyberRows.filter(r=>!isPending(r));
  const app = cyM.filter(r=>r.prevented!=="n/a");
  card(s,0.6,6.45,12.1,0.62,ICE);
  s.addText([{text:cyM.length+" scenarios on this card.  ",options:{bold:true,color:INK}},
             {text:"Prevented where a preventive layer applies: "+app.filter(r=>r.prevented==="yes").length+"/"+app.length+".  Detected: "+cyM.filter(r=>r.detected==="yes").length+"/"+cyM.length+".  Scenario 09 is the single n/a row — no preventive layer by design; see the headline slide.",options:{color:"33465B"}}],
    {x:0.85,y:6.53,w:11.6,h:0.46,fontFace:BODY,fontSize:11,isTextBox:true,margin:0});
};

// ---- safetyCard : SAFETY SCORECARD TABLE ----
S.safetyCard = function(){
  const s=light("Operational-Safety Scorecard — Per Scenario");
  s.addText("The interlocking's own answers. These are the scenarios where an authenticated request reached the signalling layer and the command itself was judged.",
    {x:0.6,y:1.18,w:12.1,h:0.32,fontFace:BODY,fontSize:12.5,italic:true,color:SLATE,isTextBox:true,margin:0});
  const head=["#","Scenario","Also on cyber card","Operational command rejected","Detected","TTD"].map(h=>({text:h,options:{bold:true,color:WHITE,fill:{color:NAVY},valign:"middle",align:"center"}}));
  const body=safetyRows.map((r,ri)=>{
    const base={valign:"middle",fill:{color:ri%2?WHITE:"F4F8FC"}};
    if(isPending(r)) return [
      {text:r.n,options:Object.assign({},base,{bold:true,color:SEA,align:"center"})},
      {text:r.title,options:Object.assign({},base,{color:INK})},
      {text:"NOT MEASURED",options:Object.assign({},base,{color:AMBER,bold:true,align:"center",colspan:4})},
    ];
    return [
      {text:r.n,options:Object.assign({},base,{bold:true,color:SEA,align:"center"})},
      {text:r.title,options:Object.assign({},base,{color:INK})},
      {text:(r.category==="both"?"yes":"—"),options:Object.assign({},base,{align:"center",color:r.category==="both"?TEAL:SLATE})},
      {text:(r.prevented==="yes"?"✓  REJECTED":"✗  not rejected"),options:Object.assign({},base,{bold:true,align:"center",color:r.prevented==="yes"?GREEN:RED})},
      {text:(r.detected==="yes"?"✓ yes":"✗ no"),options:Object.assign({},base,{bold:true,align:"center",color:r.detected==="yes"?GREEN:RED})},
      {text:(r.ttd===null?"–":r.ttd+" s"),options:Object.assign({},base,{align:"center",color:INK})},
    ];
  });
  s.addTable([head].concat(body),{x:0.6,y:1.6,w:12.1,colW:[0.7,4.3,1.9,2.9,1.3,1.0],rowH:0.5,fontFace:BODY,fontSize:11.5,border:{type:"solid",color:LINE,pt:1},valign:"middle"});
  const sfM = safetyRows.filter(r=>!isPending(r));
  card(s,0.6,4.9,5.9,1.0,WHITE);
  s.addText(sfM.filter(r=>r.prevented==="yes").length+" / "+sfM.length,
    {x:0.85,y:4.98,w:1.8,h:0.82,fontFace:HEAD,fontSize:30,bold:true,color:GREEN,align:"center",valign:"middle",isTextBox:true,margin:0});
  s.addText("operational commands rejected by the interlocking. Every one of these requests had already passed the gateway.",
    {x:2.75,y:5.0,w:3.6,h:0.8,fontFace:BODY,fontSize:11,color:"33465B",valign:"middle",isTextBox:true,margin:0});
  card(s,6.8,4.9,5.9,1.0,WHITE);
  s.addText("4",{x:7.05,y:4.98,w:1.0,h:0.82,fontFace:HEAD,fontSize:30,bold:true,color:TEAL,align:"center",valign:"middle",isTextBox:true,margin:0});
  s.addText("of these six (12, 13, 14, 16) also appear on the cybersecurity card. They are counted once on each, never added.",
    {x:8.15,y:5.0,w:4.3,h:0.8,fontFace:BODY,fontSize:11,color:"33465B",valign:"middle",isTextBox:true,margin:0});
  card(s,0.6,6.0,12.1,1.05,"3A2E12");
  s.addText([{text:"An honest limit of this run.  ",options:{bold:true,color:GOLD}},
             {text:"The runner's invariant column is empty for all 18 rows: the scenarios captured the rejections, but did not emit a machine-readable invariant= token for the runner to record. So this deck does NOT claim per-scenario invariant attribution from the attack run. Invariant naming is evidenced separately and directly — by the captured HTTP verdicts, by /ilk/invariants, and by the 158-test suite that pins each invariant to its proving test.",options:{color:ICE}}],
    {x:0.85,y:6.08,w:11.6,h:0.9,fontFace:BODY,fontSize:11,isTextBox:true,margin:0});
};

// ---- detectionChart : DETECTION CHART ----
S.detectionChart = function(){
  const s=light("Detection Time Per Scenario");
  const m = ATTACK_RESULTS.filter(r=>!isPending(r) && typeof r.ttd==="number");
  const mttd = m.length ? m.reduce((a,b)=>a+b.ttd,0)/m.length : 0;
  s.addText("Measured per scenario by the runner: the interval from the attack action to the SIEM alert. Mean "+mttd.toFixed(1)+" s across "+m.length+" scenarios.",
    {x:0.6,y:1.18,w:12.1,h:0.32,fontFace:BODY,fontSize:12.5,italic:true,color:SLATE,isTextBox:true,margin:0});
  s.addChart(p.ChartType.bar,[{name:"Time to detect (s)",labels:m.map(r=>"S"+r.n),values:m.map(r=>r.ttd)}],
    {x:0.6,y:1.6,w:8.4,h:4.0,barDir:"col",chartColors:[TEAL],showTitle:false,
     showValue:true,dataLabelPosition:"outEnd",dataLabelColor:SLATE,dataLabelFontSize:9,dataLabelFontFace:BODY,
     showLegend:false,catAxisLabelColor:SLATE,catAxisLabelFontSize:9,valAxisHidden:true,valGridLine:{style:"none"},catGridLine:{style:"none"}});
  const notes=[
    [GREEN,"Most under 35 s","Detection is fast because logs leave the host by read-only volume within seconds, not on a schedule."],
    [AMBER,"S11 is the outlier at 153 s","The session reaper runs on a timed cycle. Waiting for the next cycle is the design, not a weakness — and reporting the real number is the point."],
    [TEAL,"S09 at 47 s","Detected by silence: the log source stopped reporting and the heartbeat rule fired. No preventive layer applies."],
    [SEA,"S16 at 54 s","The slowest railway scenario: it crosses both layers, so the alert waits on the second of the two evidence paths."],
  ];
  let y=1.6;
  notes.forEach(n=>{ card(s,9.25,y,3.45,0.98,WHITE);
    s.addShape(p.ShapeType.roundRect,{x:9.45,y:y+0.16,w:0.1,h:0.66,rectRadius:0.04,fill:{color:n[0]}});
    s.addText(n[1],{x:9.65,y:y+0.08,w:2.9,h:0.3,fontFace:HEAD,fontSize:11.5,bold:true,color:INK,isTextBox:true,margin:0});
    s.addText(n[2],{x:9.65,y:y+0.36,w:2.95,h:0.58,fontFace:BODY,fontSize:9,color:"33465B",isTextBox:true,margin:0});
    y+=1.04; });
  card(s,0.6,5.75,12.1,1.3,ICE);
  s.addText("What the “before” run showed",{x:0.85,y:5.85,w:5.4,h:0.3,fontFace:HEAD,fontSize:14,bold:true,color:INK,isTextBox:true,margin:0});
  s.addText("Every scenario was also run against a deliberately weak target, where it succeeds. That is what makes these numbers an evaluation of the hardening rather than a description of a system that happened not to be attacked successfully. Prevention is proven positively — drop counters increment on named rules and packets are captured — never by reporting that something was “unreachable”.",
    {x:0.85,y:6.16,w:11.6,h:0.85,fontFace:BODY,fontSize:12,color:"33465B",isTextBox:true,margin:0});
};

// ---- discussion : DISCUSSION ----
S.discussion = function(){
  const s=light("Discussion — What The Numbers Mean");
  const left=[
    [GREEN,"No blind spots","Every control blocked its attack and raised an alert. Prevention without detection would mean an attacker could retry unobserved; detection without prevention would mean we only watch."],
    [TEAL,"The seam held","Scenarios 12, 13, 14 and 16 crossed from the gateway into the signalling layer. In each, the request was authenticated and the command was still refused — which is the result the whole two-layer design exists to produce."],
    [SEA,"Retargeting cost two lines","One nftables rule and one PermitOpen entry. A boundary that needs rewriting when the protected process changes was never a boundary; this one was not rewritten."],
    [AMBER,"The engine held under load","Over 8,000 dispatched ticks the invariant table stayed clean, with one LOW TRAIN_DELAY alarm — and that alarm is a scheduling artefact, discussed on the next slide."],
  ];
  let y=1.3;
  left.forEach(r=>{ card(s,0.6,y,7.6,1.3,WHITE);
    s.addShape(p.ShapeType.roundRect,{x:0.8,y:y+0.2,w:0.12,h:0.9,rectRadius:0.05,fill:{color:r[0]}});
    s.addText(r[1],{x:1.05,y:y+0.12,w:6.9,h:0.32,fontFace:HEAD,fontSize:14,bold:true,color:INK,isTextBox:true,margin:0});
    s.addText(r[2],{x:1.05,y:y+0.44,w:7.0,h:0.78,fontFace:BODY,fontSize:11,color:"33465B",isTextBox:true,margin:0});
    y+=1.38; });
  card(s,8.45,1.3,4.25,2.6,ICE);
  s.addText("Compared with the previous lab",{x:8.7,y:1.42,w:3.8,h:0.32,fontFace:HEAD,fontSize:13.5,bold:true,color:INK,isTextBox:true,margin:0});
  s.addText("The water-tank environment scored 11/11 prevented and 11/11 detected, with a mean time to detect of about 23 s. That was a real measurement of the eleven gateway attacks and it is reported here as history, not as a railway result.\n\nThe railway run is slower on average because seven of its scenarios are new and two of them wait on timed cycles — the reaper and the heartbeat.",
    {x:8.7,y:1.78,w:3.8,h:2.05,fontFace:BODY,fontSize:10.5,color:"33465B",isTextBox:true,margin:0});
  card(s,8.45,4.05,4.25,2.6,WHITE);
  s.addText("What a reviewer should push on",{x:8.7,y:4.17,w:3.8,h:0.32,fontFace:HEAD,fontSize:13.5,bold:true,color:RED,isTextBox:true,margin:0});
  s.addText("Three fair challenges, all of which we accept:\n\n·  The interlocking is a teaching model, not an assessed product.\n\n·  The attack run did not record invariant attribution per scenario.\n\n·  The regulator never dispatches the two InterCity services.\n\nAll three are on the limitations slide, in those words.",
    {x:8.7,y:4.53,w:3.8,h:2.05,fontFace:BODY,fontSize:10.5,color:"33465B",isTextBox:true,margin:0});
  s.addText("Prevention is scored only where a preventive layer applies. Detection is scored on every scenario. The two scorecards are never added.",
    {x:0.6,y:6.8,w:12.1,h:0.32,fontFace:BODY,fontSize:11,italic:true,color:TEAL,isTextBox:true,margin:0});
};

// ---- regulator : THE REGULATOR LIMITATION ----
S.regulator = function(){
  const s=light("The Weak Part Is The Regulator, Not The Interlocking");
  s.addText("The most important limitation in the project, stated as precisely as we can state it.",
    {x:0.6,y:1.2,w:12.1,h:0.35,fontFace:BODY,fontSize:13,italic:true,color:SLATE,isTextBox:true,margin:0});
  card(s,0.6,1.65,5.9,2.45,ICE);
  s.addText("What happens",{x:0.85,y:1.77,w:5.4,h:0.32,fontFace:HEAD,fontSize:14.5,bold:true,color:INK,isTextBox:true,margin:0});
  s.addText([
    {text:"Over 8,000 dispatched ticks the invariant table stays clean and the only alarm is a LOW TRAIN_DELAY.",options:{bullet:{code:"2022",indent:14},color:"33465B",breakLine:true,paraSpaceAfter:6}},
    {text:"TR2001, TR3001 and TR3002 circulate normally — six to seven station stops each.",options:{bullet:{code:"2022",indent:14},color:"33465B",breakLine:true,paraSpaceAfter:6}},
    {text:"But the two InterCity services are never dispatched at all.",options:{bullet:{code:"2022",indent:14},color:RED,breakLine:true,paraSpaceAfter:6}},
  ],{x:0.9,y:2.13,w:5.5,h:1.9,fontFace:BODY,fontSize:12,isTextBox:true,margin:0});
  card(s,6.8,1.65,5.9,2.45,WHITE);
  s.addText("Why",{x:7.05,y:1.77,w:5.4,h:0.32,fontFace:HEAD,fontSize:14.5,bold:true,color:INK,isTextBox:true,margin:0});
  s.addText("The gridlock-avoidance rule demands two free platforms at a non-terminating station before it will dispatch a service through it. Industrial Junction rarely has two free platforms, so those services wait indefinitely.\n\nThree attempts to relax the platform reserve each re-opened a real deadlock. The conservative rule therefore stands, and the limitation is reported instead of being traded for a deadlock.",
    {x:7.05,y:2.13,w:5.45,h:1.9,fontFace:BODY,fontSize:12,color:"33465B",isTextBox:true,margin:0});
  card(s,0.6,4.25,12.1,1.0,NAVY);
  s.addText([{text:"This is a scheduling limitation, not a safety one.  ",options:{bold:true,color:GOLD}},
             {text:"No invariant is violated at any point. The interlocking refuses unsafe movements exactly as designed; what the regulator fails to do is use the railway efficiently. Those are different claims, and conflating them would be the easiest way to overstate this project.",options:{color:WHITE}}],
    {x:0.9,y:4.37,w:11.5,h:0.78,fontFace:BODY,fontSize:13.5,isTextBox:true,margin:0});
  card(s,0.6,5.4,12.1,1.0,ICE);
  s.addText("And the held trains say why",{x:0.85,y:5.5,w:5.4,h:0.3,fontFace:HEAD,fontSize:14,bold:true,color:SEA,isTextBox:true,margin:0});
  s.addText("A held service publishes Train.regulation_note — for example “waiting for a platform at ST_IJN” — rather than sitting silently at a signal. A system that cannot explain its own inaction is unusable by a signaller, so the explanation is part of the state, visible on the OCC Trains page.",
    {x:0.85,y:5.82,w:11.6,h:0.55,fontFace:BODY,fontSize:12,color:"33465B",isTextBox:true,margin:0});
  s.addText("Worth noticing: this limitation was found by running the engine for 8,000 ticks and reading the result honestly, not by a test asserting what we hoped. Extended running is how scheduling behaviour becomes visible at all.",
    {x:0.6,y:6.55,w:12.1,h:0.45,fontFace:BODY,fontSize:11.5,italic:true,color:TEAL,isTextBox:true,margin:0});
};

// ---- limitations : HONEST LIMITATIONS ----
S.limitations = function(){
  const s=light("Honest Limitations");
  s.addText("The project's credibility rests on these being stated plainly rather than buried in a footnote. None of them is discovered by a reviewer — all were found and written down by the team.",
    {x:0.6,y:1.14,w:12.1,h:0.32,fontFace:BODY,fontSize:12,italic:true,color:SLATE,isTextBox:true,margin:0});
  const lims=[
    [RED,"1","No safety-certification claim, at all",
     "This is not EN 50128 / EN 50129 assessed, it is not a signalling product, and the interlocking is a teaching model of one. No SIL, ETCS or CBTC compliance is claimed or implemented anywhere."],
    [AMBER,"2","I5 is narrowed to the point's common (throat) section",
     "Not every section the point protects. The strict reading deadlocks a double fan junction even though every individual decision is correct. What actually stops a point moving under an authorised movement is the route lock. Documented at length in interlocking.py."],
    [AMBER,"3","Signal authority is derived from geometry",
     "network.json lists only entry signals, so authorising_route() computes authority from the layout. Without that derivation an intermediate signal such as SG_NOR_1 could never clear at all. It is a limitation of the data model, handled in code."],
    [TEAL,"4","The regulator never dispatches the two InterCity services",
     "A scheduling limitation, not a safety one — no invariant is violated. See the previous slide for the full account, including the three attempts to relax the platform reserve."],
    [TEAL,"5","Engine tests run with the automatic signaller off",
     "So that each assertion is about a known tick. Determinism, the invariant sweeps and SC01 run with it on, which is the service configuration — but the bulk of the unit suite does not."],
    [RED,"6","Attack #8 has no live Modbus listener behind it",
     "Retiring the water-tank PLC removed the lab's only Modbus service. The fw2 drop is real and the ruleset property holds, but #8 proves a property of the ruleset, not the protection of a running endpoint. Stated in the header of infra/fw/fw2.nft."],
    [SLATE,"7","The attack run recorded no per-scenario invariant attribution",
     "The invariant column is empty for all 18 rows. Invariant naming is evidenced directly instead — captured HTTP verdicts, /ilk/invariants, and the 158-test suite."],
    [SLATE,"8","Standard clause numbers need checking before external use",
     "The SR/clause numbers cited for IEC 62443-3-3 should be verified against the licensed texts before any submission outside this course."],
  ];
  let y=1.5;
  lims.forEach(l=>{ const cx=0.6+((lims.indexOf(l))%2)*6.15, cy=y+Math.floor(lims.indexOf(l)/2)*1.36;
    card(s,cx,cy,5.95,1.26,WHITE);
    dot(s,cx+0.2,cy+0.2,0.44,l[0],l[1]);
    s.addText(l[2],{x:cx+0.75,y:cy+0.1,w:5.05,h:0.44,fontFace:HEAD,fontSize:12,bold:true,color:INK,isTextBox:true,margin:0});
    s.addText(l[3],{x:cx+0.75,y:cy+0.5,w:5.05,h:0.7,fontFace:BODY,fontSize:9.5,color:"33465B",isTextBox:true,margin:0}); });
  card(s,0.6,6.72,12.1,0.6,"3A2E12");
  s.addText([{text:"And the one that frames the whole project:  ",options:{bold:true,color:GOLD}},
             {text:"no confirmed catastrophic train crash directly caused by a cyberattack has been established publicly. This work addresses a recognised risk scenario, not a claimed historical catastrophe.",options:{color:ICE}}],
    {x:0.85,y:6.78,w:11.6,h:0.48,fontFace:BODY,fontSize:10.5,isTextBox:true,margin:0});
};

// ---- removed: WHAT IS RETIRED ----

// ---- demo : DEMO (dark) ----
S.demo = function(){
  const s=dark();
  s.addText("DEMONSTRATION — WHAT WE CAN SHOW",{x:0.9,y:0.95,w:11.5,h:0.5,fontFace:BODY,fontSize:14,bold:true,color:GOLD,charSpacing:3,isTextBox:true,margin:0});
  s.addText("The whole system, end to end",{x:0.9,y:1.4,w:11.5,h:0.8,fontFace:HEAD,fontSize:34,bold:true,color:WHITE,isTextBox:true,margin:0});
  const steps=[
    "Segmentation — attacker→OT is filtered; the drop counter on the named rule increments (positive proof, not “unreachable”).",
    "Legitimate access — operator1 logs in with certificate + TOTP and reaches the OCC through the tunnel.",
    "Least privilege — a forward to a target outside PermitOpen is refused; operator1 cannot reach the interlocking service at all.",
    "The live OCC — eleven pages on a ticking engine: network schematic, trains, signals, tracks, routes, alarms, timeline.",
    "A safety refusal — an authenticated route request returns 409 with the invariant and the reason that produced it.",
    "The seam — a role-refused command returns 403 with no invariant. Two codes, two layers, two scorecards.",
    "Detection — the Kibana dashboard and both scorecards from the eighteen-scenario run.",
  ];
  let y=2.35;
  steps.forEach((t,i)=>{ dot(s,0.9,y,0.46,i>=4?SEA:TEAL,String(i+1));
    s.addText(t,{x:1.52,y:y-0.04,w:10.9,h:0.54,fontFace:BODY,fontSize:13,color:ICE,valign:"middle",isTextBox:true,margin:0}); y+=0.62; });
  s.addShape(p.ShapeType.roundRect,{x:0.9,y:6.75,w:11.5,h:0.45,rectRadius:0.07,fill:{color:"0A1E38"}});
  s.addText("bash integration/demo.sh   ·   bash integration/run_all.sh   ·   Kibana :5601   ·   Guacamole   ·   OCC via the tunnel",
    {x:1.05,y:6.78,w:11.2,h:0.4,fontFace:"Courier New",fontSize:11,color:GOLD,valign:"middle",isTextBox:true,margin:0});
};

// ---- conclusion : CONCLUSION ----
S.conclusion = function(){
  const s=light("Conclusion & Future Work");
  card(s,0.6,1.3,6.0,5.1,ICE);
  s.addText("What was achieved",{x:0.85,y:1.44,w:5,h:0.4,fontFace:HEAD,fontSize:17,bold:true,color:TEAL,isTextBox:true,margin:0});
  const prevApplicable = ATTACK_RESULTS.filter(r=>!isPending(r) && r.prevented!=="n/a");
  const detAll = ATTACK_RESULTS.filter(r=>!isPending(r));
  const c=[
    "One locked-down doorway is the only path from IT into OT; the two firewalls are the only multi-homed containers.",
    "Two independent factors (certificate + TOTP), no passwords; per-user least privilege; JIT access and a session reaper.",
    "Segmentation proven positively — drop counters on named rules, not “unreachable”.",
    "A 4,712-line deterministic interlocking engine with nine invariants, 158 passing tests and an AST-enforced ban on randomness.",
    "An eleven-page OCC on a live engine with no npm, no React and no build step in the OT zone.",
    prevApplicable.filter(r=>r.prevented==="yes").length+"/"+prevApplicable.length+" prevented where a preventive layer applies and "+detAll.filter(r=>r.detected==="yes").length+"/"+detAll.length+" detected across "+detAll.length+" scenarios, on two separate scorecards.",
    "Safety judged independently of security: authenticated commands refused by invariant, with 403 and 409 structurally disjoint.",
    "Aligned with NIST SP 800-207, IEC 62443-3-3 and NERC CIP-005; motivated by the ENISA railway risk scenario.",
  ];
  s.addText(c.map(t=>({text:t,options:{bullet:{code:"2713",indent:16},color:INK,breakLine:true,paraSpaceAfter:7}})),
    {x:0.9,y:1.9,w:5.5,h:3.8,fontFace:BODY,fontSize:11.5,isTextBox:true,margin:0});
  s.addText([{text:"And stated plainly: ",options:{bold:true,color:RED}},
             {text:"no safety certification is claimed, I5 is narrowed to the throat section, signal authority is derived from geometry, the regulator is conservative to the point of never dispatching two services, and attack #8 has no live Modbus listener behind it.",options:{color:"33465B"}}],
    {x:0.9,y:5.72,w:5.5,h:0.62,fontFace:BODY,fontSize:10.5,isTextBox:true,margin:0});
  card(s,6.85,1.3,5.85,5.1,WHITE);
  s.addText("Future work",{x:7.1,y:1.44,w:5,h:0.4,fontFace:HEAD,fontSize:17,bold:true,color:SEA,isTextBox:true,margin:0});
  const fwk=[
    ["Record invariant attribution in the attack runner","emit invariant= from each railway scenario so the safety scorecard carries it directly"],
    ["Widen I5 without deadlocking","model every section a point protects, with a release strategy that keeps a double fan junction live"],
    ["A less conservative regulator","dispatch the InterCity services without re-opening the deadlocks the platform reserve prevents"],
    ["Intermediate signals in the topology","so authority need not be derived from geometry"],
    ["FIDO2 / hardware keys","phishing-resistant MFA beyond TOTP"],
    ["Policy engine (PDP/PEP)","dynamic, attribute-based decisions — a fuller NIST ZTA"],
    ["Device posture checks","verify the client before access is granted"],
    ["Append-only log store","TLS push + tamper-evident storage, so #9 needs no heartbeat argument"],
    ["Continuous re-evaluation","re-check trust mid-session, not only at login"],
  ];
  let y=1.92;
  fwk.forEach(r=>{ s.addShape(p.ShapeType.ellipse,{x:7.1,y:y+0.06,w:0.2,h:0.2,fill:{color:SEA}});
    s.addText([{text:r[0]+" — ",options:{bold:true,color:INK}},{text:r[1],options:{color:"33465B"}}],
      {x:7.42,y:y-0.06,w:5.15,h:0.62,fontFace:BODY,fontSize:11,valign:"middle",isTextBox:true,margin:0}); y+=0.5; });
};

// ---- references : REFERENCES ----
S.references = function(){
  const s=light("References");
  const refs=[
    "NIST SP 800-207 (2020). Zero Trust Architecture. National Institute of Standards and Technology.",
    "IEC 62443-3-3 (2013). Industrial communication networks – System security requirements and security levels.",
    "NERC CIP-005. Cyber Security – Electronic Security Perimeter(s). North American Electric Reliability Corporation.",
    "ENISA (November 2021). Railway Cybersecurity: Good Practices in Cyber Risk Management. European Union Agency for Cybersecurity.",
    "ENISA (March 2023). Threat Landscape: Transport Sector (covering January 2021 – October 2022). European Union Agency for Cybersecurity. — source for the Iran 2021 railway disruption.",
    "WIRED. Reporting on the 2023 unauthorised radio-stop commands on the Polish rail network.",
    "European Union Agency for Railways. Presentation covering the 2022 Danish “Digital Backpack 2” supplier incident.",
    "The Register; ITnews (January 2008); Bruce Schneier (commentary). Contemporaneous reporting on the Łódź tram points incident.",
    "MITRE ATT&CK for ICS. attack.mitre.org/matrices/ics.",
    "OpenSSH Project. ssh-keygen certificate authority & sshd_config (PermitOpen, AuthenticationMethods).",
    "Elastic. Elasticsearch, Logstash, Kibana, Filebeat (ELK Stack) documentation.",
    "ElastAlert2 — jertel/elastalert2. Rule-based alerting for Elasticsearch.",
    "Apache Guacamole. Clientless remote desktop gateway — TOTP extension.",
    "nftables/ulogd, fail2ban, tlog, Google Authenticator PAM — project documentation.",
  ];
  s.addText(refs.map((t,i)=>({text:"["+(i+1)+"]  "+t,options:{color:INK,breakLine:true,paraSpaceAfter:5}})),
    {x:0.65,y:1.35,w:12.0,h:5.1,fontFace:BODY,fontSize:11.5,isTextBox:true,margin:0});
  s.addText("Note: standard SR/clause numbers should be verified against the licensed texts before external submission. The Łódź 2008 figures (four derailments, twelve injured) are as reported in the contemporaneous technology press, not in an official accident report; the pressure-sensor detail is likewise press reporting.",
    {x:0.65,y:6.55,w:12,h:0.5,fontFace:BODY,fontSize:10.5,italic:true,color:SLATE,isTextBox:true,margin:0});
};

// ---- thanks : THANKS (dark) ----
S.thanks = function(){
  const s=dark();
  const detAll = ATTACK_RESULTS.filter(r=>!isPending(r));
  const prevApplicable = detAll.filter(r=>r.prevented!=="n/a");
  s.addText("Thank you",{x:0.9,y:2.1,w:11.5,h:1.0,fontFace:HEAD,fontSize:46,bold:true,color:WHITE,isTextBox:true,margin:0});
  s.addText("Questions & discussion",{x:0.9,y:3.2,w:11.5,h:0.6,fontFace:BODY,fontSize:20,italic:true,color:GOLD,isTextBox:true,margin:0});
  s.addText(PROJECT+"  ·  "+SUBTITLE,
    {x:0.9,y:4.05,w:11.5,h:0.5,fontFace:BODY,fontSize:14,color:ICE,isTextBox:true,margin:0});
  const facts=[
    "4,712-line deterministic interlocking engine  ·  158 tests, 0 failures",
    "9 invariants, each with a proving test  ·  31 of 120 route pairs conflict",
    detAll.length+" attack scenarios executed  ·  "+prevApplicable.filter(r=>r.prevented==="yes").length+"/"+prevApplicable.length+" prevented where a preventive layer applies  ·  "+detAll.filter(r=>r.detected==="yes").length+"/"+detAll.length+" detected",
    "Two scorecards, kept separate  ·  403 and 409 structurally disjoint",
  ];
  s.addText(facts.map(t=>({text:t,options:{bullet:{code:"2022",indent:14},color:ICE,breakLine:true,paraSpaceAfter:5}})),
    {x:1.0,y:4.65,w:11.4,h:1.5,fontFace:BODY,fontSize:12.5,isTextBox:true,margin:0});
  s.addText("Arab Academy for Science, Technology & Maritime Transport (AAST)  ·  College of Computing and Technology  ·  "+ASOF,
    {x:0.9,y:6.3,w:11.5,h:0.35,fontFace:BODY,fontSize:12,bold:true,color:GOLD,isTextBox:true,margin:0});
  s.addText("No safety certification is claimed. The interlocking is a teaching model of one. Limitations are stated on their own slide, not in this footnote.",
    {x:0.9,y:6.68,w:11.5,h:0.5,fontFace:BODY,fontSize:11,italic:true,color:"9DB4CC",isTextBox:true,margin:0});
};

  return p;
}

// ---- build the AAST deck ----
(async () => {
  for (const V of VARIANTS){
    const deck = buildDeck(V);
    // DECK_OUT_DIR is a verification escape hatch only (used to prove the build when
    // PowerPoint holds the real file open). The deliverable path is the default.
    const out = path.join(process.env.DECK_OUT_DIR || __dirname, V.file);
    const f = await deck.writeFile({ fileName: out });
    console.log("WROTE", f, "slides:", PAGE, "figures:", FIG);
  }
})().catch(e=>{ console.error("FAILED", e); process.exit(1); });
