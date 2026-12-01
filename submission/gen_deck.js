const pptxgen = require("pptxgenjs");
const p = new pptxgen();
p.defineLayout({ name: "W", width: 13.333, height: 7.5 });
p.layout = "W";
p.author = "OT Gateway Team";
p.title = "Zero-Trust Secure Remote Access Gateway for OT";

// ---- palette (hex, no #) ----
const NAVY="0F2A4A", NAVY2="0A1E38", INK="0C1B2E", WHITE="FFFFFF", ICE="EAF2FB",
      TEAL="1C7293", SEA="0E9594", GREEN="1E9E57", AMBER="E08A1E", RED="CF4949",
      SLATE="5E7693", CARD="F3F7FC", LINE="D7E3F0", GOLD="F2C14E";
const HEAD="Cambria", BODY="Calibri";

// ---- helpers ----
function footer(s, n){
  s.addText("Zero-Trust Secure Remote Access Gateway for OT", {x:0.5,y:7.03,w:9,h:0.3,fontFace:BODY,fontSize:9,color:SLATE,align:"left",isTextBox:true,margin:0});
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

// =================================================================== 1 TITLE
(function(){
  const s=p.addSlide(); s.background={color:NAVY};
  s.addShape(p.ShapeType.rect,{x:0,y:0,w:13.333,h:7.5,fill:{color:NAVY}});
  // subtle motif: three faint rounded rects
  [["0E9594",10.4],["1C7293",11.3],["F2C14E",12.2]].forEach(([c,x],i)=>{
    s.addShape(p.ShapeType.roundRect,{x,y:0.5,w:0.6,h:0.6,rectRadius:0.08,fill:{color:c,transparency:55}});
  });
  s.addText("CYBER-PHYSICAL SECURITY  ·  COURSE PROJECT",{x:0.9,y:1.5,w:11.5,h:0.4,fontFace:BODY,fontSize:14,bold:true,color:GOLD,charSpacing:3,isTextBox:true,margin:0});
  s.addText("Zero-Trust Secure Remote Access Gateway for OT",{x:0.9,y:2.0,w:11.5,h:1.6,fontFace:HEAD,fontSize:42,bold:true,color:WHITE,isTextBox:true,margin:0,lineSpacingMultiple:0.95});
  s.addText("A software-only cyber-physical security lab: defend \u2192 attack \u2192 fix \u2192 measure",{x:0.9,y:3.7,w:11.5,h:0.5,fontFace:BODY,fontSize:18,italic:true,color:ICE,isTextBox:true,margin:0});
  // team + meta
  s.addText("TEAM MEMBERS",{x:0.9,y:4.5,w:11.5,h:0.3,fontFace:BODY,fontSize:12,bold:true,color:GOLD,charSpacing:2,isTextBox:true,margin:0});
  const team=[
    ["Ahmed Khaled Abdelhameed","231015066"],["Ali Ayman Abdelfattah","231006742"],
    ["Kareem Hisham Wahbah","231004558"],["Raghdah Ashraf Mohamed","231004784"],
    ["Khaled Saied Amer","231004839"],
  ];
  team.forEach((m,i)=>{ const col=i<3?0.9:6.9; const row=i<3?i:i-3;
    s.addText([{text:m[0]+"  ",options:{color:WHITE}},{text:"("+m[1]+")",options:{color:"9DB4CC"}}],
      {x:col,y:4.85+row*0.33,w:5.9,h:0.32,fontFace:BODY,fontSize:13,isTextBox:true,margin:0}); });
  s.addText([
    {text:"Arab Academy for Science, Technology & Maritime Transport (AAST)",options:{color:WHITE}},
  ],{x:0.9,y:5.82,w:11.5,h:0.32,fontFace:BODY,fontSize:13,bold:true,isTextBox:true,margin:0});
  s.addText("College of Computing and Technology  ·  Course: Cyber-Physical Security",
    {x:0.9,y:6.15,w:11.5,h:0.32,fontFace:BODY,fontSize:12.5,color:ICE,isTextBox:true,margin:0});
  s.addText([
    {text:"Supervised by:  ",options:{bold:true,color:GOLD}},
    {text:"Prof. Ammar Ibrahim    ·    Eng. Mahmoud Naqa",options:{color:WHITE}},
  ],{x:0.9,y:6.5,w:11.5,h:0.32,fontFace:BODY,fontSize:12.5,isTextBox:true,margin:0});
  s.addText("All results in this deck reflect the actual, running implementation.",{x:0.9,y:6.86,w:11.5,h:0.3,fontFace:BODY,fontSize:11,italic:true,color:"9DB4CC",isTextBox:true,margin:0});
})();

// =================================================================== 2 AGENDA
(function(){
  const s=p.addSlide(); s.background={color:WHITE}; title(s,"Agenda"); footer(s,2);
  const items=[
    ["01","Introduction & background"],["02","Problem statement & motivation"],
    ["03","Aim & objectives"],["04","Literature review / related work"],
    ["05","System requirements"],["06","Analysis & design"],
    ["07","Architecture & diagrams"],["08","Implementation & technologies"],
    ["09","Testing & evaluation"],["10","Results & discussion"],
    ["11","Live demonstration"],["12","Conclusion & future work"],
  ];
  const col=[0.6,6.9]; let yy=[1.5,1.5];
  items.forEach((it,i)=>{ const c=i%2; const x=col[c]; const y=yy[c];
    dot(s,x,y,0.5,i<6?TEAL:SEA,it[0]);
    s.addText(it[1],{x:x+0.65,y:y,w:5.6,h:0.5,fontFace:BODY,fontSize:16,color:INK,valign:"middle",isTextBox:true,margin:0});
    yy[c]+=0.85;
  });
})();

// =================================================================== 3 INTRO
(function(){
  const s=p.addSlide(); s.background={color:WHITE}; title(s,"Introduction & Background"); footer(s,3);
  const rows=[
    [TEAL,"OT / ICS","Operational Technology \u2014 the PLCs, HMIs and sensors that run physical processes (power, water, factories)."],
    [SEA,"The need","Engineers and external vendors must access OT remotely for maintenance and support."],
    [AMBER,"The danger","OT devices are old, rarely patched, and speak insecure protocols (Modbus has no auth or encryption)."],
    [RED,"The boundary","The gateway at the IT/OT boundary (Purdue Level 3.5) is where that remote access must be controlled."],
  ];
  let y=1.45;
  rows.forEach(r=>{ card(s,0.6,y,12.1,1.15);
    dot(s,0.9,y+0.33,0.5,r[0]);
    s.addText(r[1],{x:1.6,y:y+0.14,w:3.0,h:0.5,fontFace:HEAD,fontSize:18,bold:true,color:INK,isTextBox:true,margin:0});
    s.addText(r[2],{x:4.6,y:y+0.14,w:7.9,h:0.9,fontFace:BODY,fontSize:14,color:"33465B",valign:"middle",isTextBox:true,margin:0});
    y+=1.33;
  });
})();

// =================================================================== 4 PROBLEM
(function(){
  const s=p.addSlide(); s.background={color:WHITE}; title(s,"Problem Statement & Motivation"); footer(s,4);
  s.addText("Remote access is the #1 way attackers get into OT networks.",{x:0.6,y:1.35,w:12.1,h:0.5,fontFace:HEAD,fontSize:20,bold:true,color:TEAL,isTextBox:true,margin:0});
  // stat callouts
  const stats=[["#1","entry vector into OT: remote access / stolen credentials",TEAL],
               ["0","authentication or encryption in the Modbus protocol",RED],
               ["502","the one TCP port that, if reached, lets you control the process",AMBER]];
  let x=0.6; stats.forEach(st=>{ card(s,x,2.1,3.9,1.9);
    s.addText(st[0],{x:x,y:2.25,w:3.9,h:0.9,fontFace:HEAD,fontSize:48,bold:true,color:st[2],align:"center",isTextBox:true,margin:0});
    s.addText(st[1],{x:x+0.3,y:3.15,w:3.3,h:0.75,fontFace:BODY,fontSize:12.5,color:"33465B",align:"center",valign:"top",isTextBox:true,margin:0});
    x+=4.15; });
  card(s,0.6,4.3,12.1,2.35,ICE);
  s.addText("Why it matters",{x:0.9,y:4.5,w:11.5,h:0.4,fontFace:HEAD,fontSize:16,bold:true,color:INK,isTextBox:true,margin:0});
  const w=[
    "Real incidents (Ukraine grid, Colonial Pipeline, water utilities) began with remote access or stolen credentials.",
    "You cannot run antivirus on a PLC \u2014 for OT, availability matters more than confidentiality; controls must sit around the devices.",
    "NERC CIP-005 and IEC 62443-3-3 require an intermediate system with MFA for interactive remote access \u2014 exactly this gateway.",
  ];
  s.addText(w.map((t,i)=>({text:t,options:{bullet:{code:"2022",indent:18},color:"33465B",breakLine:true,paraSpaceAfter:8}})),
    {x:0.95,y:4.95,w:11.4,h:1.6,fontFace:BODY,fontSize:14,isTextBox:true,margin:0});
})();

// =================================================================== 5 AIM
(function(){
  const s=p.addSlide(); s.background={color:WHITE}; title(s,"Aim & Objectives"); footer(s,5);
  card(s,0.6,1.4,12.1,1.2,NAVY);
  s.addText("AIM",{x:0.9,y:1.55,w:1.5,h:0.4,fontFace:BODY,fontSize:12,bold:true,color:GOLD,charSpacing:2,isTextBox:true,margin:0});
  s.addText("Build the single, zero-trust secure remote-access gateway between IT and a simulated OT network, then prove it by attacking it and measuring prevention and detection.",
    {x:0.9,y:1.9,w:11.5,h:0.6,fontFace:BODY,fontSize:15,color:WHITE,isTextBox:true,margin:0});
  const objs=[
    "Segment the network into zones with two default-deny firewalls and prove traffic really passes through them.",
    "Enforce one login flow \u2014 a CA-signed certificate AND a TOTP code \u2014 with per-user least-privilege access.",
    "Provide just-in-time access with time-boxed certificates and a session reaper.",
    "Ship logs to a separate SIEM and detect every attack with one rule per scenario.",
    "Run 11 attacks before and after hardening and score prevention + detection with evidence.",
  ];
  let y=2.95;
  objs.forEach((o,i)=>{ dot(s,0.7,y,0.45,TEAL,String(i+1));
    s.addText(o,{x:1.35,y:y-0.05,w:11.2,h:0.55,fontFace:BODY,fontSize:14.5,color:INK,valign:"middle",isTextBox:true,margin:0}); y+=0.82; });
})();

// =================================================================== 6 LITERATURE
(function(){
  const s=p.addSlide(); s.background={color:WHITE}; title(s,"Literature Review / Related Work"); footer(s,6);
  const cards=[
    ["NIST SP 800-207","Zero Trust Architecture \u2014 never trust by location; per-user, per-resource, time-limited, verified every session, monitored.",TEAL],
    ["IEC 62443-3-3","OT security system requirements \u2014 FR1 identification & authentication, FR5 restricted data flow (SR 1.1/1.2, 2.1, 5.1).",SEA],
    ["NERC CIP-005","Electronic Security Perimeter \u2014 requires an intermediate system + encryption + MFA for interactive remote access.",GOLD],
    ["Jump host / bastion","Established pattern: force all access through one hardened intermediate host instead of direct connections.",SLATE],
  ];
  let x=0.6,y=1.45;
  cards.forEach((c,i)=>{ const cx=x+(i%2)*6.15; const cy=y+Math.floor(i/2)*1.65;
    card(s,cx,cy,5.95,1.45);
    s.addShape(p.ShapeType.roundRect,{x:cx+0.25,y:cy+0.25,w:0.14,h:0.95,rectRadius:0.06,fill:{color:c[2]}});
    s.addText(c[0],{x:cx+0.55,y:cy+0.2,w:5.2,h:0.4,fontFace:HEAD,fontSize:16,bold:true,color:INK,isTextBox:true,margin:0});
    s.addText(c[1],{x:cx+0.55,y:cy+0.6,w:5.25,h:0.8,fontFace:BODY,fontSize:12.5,color:"33465B",isTextBox:true,margin:0});
  });
  s.addText("Our contribution: we extend a basic SSH jump host into a full defend\u2013attack\u2013fix\u2013measure lab \u2014 3 zones + 2 firewalls, short-lived certificates, JIT, a central SIEM, 11 scored attacks, and a fair comparison with a browser gateway (Apache Guacamole).",
    {x:0.6,y:4.95,w:12.1,h:1.3,fontFace:BODY,fontSize:14,italic:true,color:TEAL,isTextBox:true,margin:0});
})();

// =================================================================== 7 REQUIREMENTS
(function(){
  const s=p.addSlide(); s.background={color:WHITE}; title(s,"System Requirements"); footer(s,7);
  s.addText("Functional",{x:0.6,y:1.35,w:6,h:0.4,fontFace:HEAD,fontSize:18,bold:true,color:TEAL,isTextBox:true,margin:0});
  const f=[
    "Only the gateway may bridge corp and OT; all else is dropped and logged.",
    "Login requires a CA-signed certificate AND a TOTP code; no passwords.",
    "Each user may forward only to their allowed port (PermitOpen).",
    "Vendor access is just-in-time; expired sessions are killed by a reaper.",
    "Every security event is shipped to a SIEM and raises an alert.",
  ];
  s.addText(f.map(t=>({text:t,options:{bullet:{code:"2022",indent:16},color:INK,breakLine:true,paraSpaceAfter:9}})),
    {x:0.65,y:1.85,w:6.0,h:3.4,fontFace:BODY,fontSize:13.5,isTextBox:true,margin:0});
  s.addText("Non-Functional",{x:6.95,y:1.35,w:6,h:0.4,fontFace:HEAD,fontSize:18,bold:true,color:SEA,isTextBox:true,margin:0});
  const nf=[
    ["Security","default-deny, least privilege, air-gapped CA, read-only log path"],
    ["Reproducibility","every run from a clean docker compose up; software only"],
    ["Observability","positive proof \u2014 drop counters + packet captures, not \u201cunreachable\u201d"],
    ["Performance","detection in ~20\u201330 s (mean time to detect)"],
    ["Portability","all in Docker; no physical hardware"],
    ["Safety","PLC tank clamps 0\u2013100% \u2014 attacks use safe values only"],
  ];
  let y=1.9;
  nf.forEach(r=>{ s.addText([{text:r[0]+"  ",options:{bold:true,color:INK}},{text:r[1],options:{color:"33465B"}}],
    {x:6.95,y:y,w:5.8,h:0.55,fontFace:BODY,fontSize:13,valign:"middle",isTextBox:true,margin:0}); y+=0.56; });
})();

// =================================================================== 8 DESIGN
(function(){
  const s=p.addSlide(); s.background={color:WHITE}; title(s,"System Analysis & Design \u2014 5 Pillars"); footer(s,8);
  const pil=[
    ["1","Traffic really goes through the firewalls","Isolated zones; endpoints route via the firewall; blocking proven with drop counters.",TEAL],
    ["2","One login flow: certificate, then TOTP","Two independent factors, ANDed in order; no password ever works.",SEA],
    ["3","Just-in-time access, including open sessions","Air-gapped CA; certs valid only in the window; a reaper kills expired sessions.",GOLD],
    ["4","Logs leave before an attacker can touch them","Read-only one-way volumes to a separate SIEM; a heartbeat detects silence.",AMBER],
    ["5","Safe, repeatable testing","PLC clamps 0\u2013100%; every run from a clean, tagged build.",SLATE],
  ];
  let y=1.4;
  pil.forEach(r=>{ card(s,0.6,y,12.1,0.97);
    dot(s,0.85,y+0.24,0.5,r[3],r[0]);
    s.addText(r[1],{x:1.55,y:y+0.12,w:5.4,h:0.75,fontFace:HEAD,fontSize:14.5,bold:true,color:INK,valign:"middle",isTextBox:true,margin:0});
    s.addText(r[2],{x:7.0,y:y+0.12,w:5.5,h:0.75,fontFace:BODY,fontSize:12.5,color:"33465B",valign:"middle",isTextBox:true,margin:0});
    y+=1.07; });
})();

// =================================================================== 9 ARCHITECTURE
(function(){
  const s=p.addSlide(); s.background={color:WHITE}; title(s,"System Architecture"); footer(s,9);
  function zone(x,name,sub,items,col){
    card(s,x,1.45,3.55,2.5,WHITE);
    s.addShape(p.ShapeType.roundRect,{x:x,y:1.45,w:3.55,h:0.5,rectRadius:0.1,fill:{color:col}});
    s.addText(name,{x:x,y:1.47,w:3.55,h:0.46,fontFace:HEAD,fontSize:15,bold:true,color:WHITE,align:"center",valign:"middle",isTextBox:true,margin:0});
    s.addText(sub,{x:x,y:2.0,w:3.55,h:0.3,fontFace:BODY,fontSize:10,color:SLATE,align:"center",isTextBox:true,margin:0});
    s.addText(items.map(t=>({text:t,options:{bullet:{code:"2022",indent:12},breakLine:true,paraSpaceAfter:4}})),
      {x:x+0.3,y:2.35,w:3.0,h:1.55,fontFace:BODY,fontSize:11.5,color:INK,isTextBox:true,margin:0});
  }
  zone(0.55,"CORP  10.10.1.0/24","Information Technology",["corp-ws  .10","attacker  .66"],TEAL);
  zone(4.9,"DMZ  10.10.2.0/24","Gateway (Level 3.5)",["jumphost  .10:22","guacamole  .20:8080"],SEA);
  zone(9.25,"OT  10.10.3.0/24","Operational Technology",["HMI (Node-RED) .10:1880","PLC (tank) .20:502 / :8080"],"B5651B");
  // firewalls between
  function fw(x,label){ s.addShape(p.ShapeType.roundRect,{x,y:2.1,w:0.35,h:1.2,rectRadius:0.06,fill:{color:RED}});
    s.addText(label,{x:x-0.35,y:3.33,w:1.05,h:0.5,fontFace:BODY,fontSize:10,bold:true,color:RED,align:"center",isTextBox:true,margin:0});}
  fw(4.33,"fw1\nDROP"); fw(8.68,"fw2\nDROP");
  // arrows
  s.addShape(p.ShapeType.line,{x:4.1,y:2.6,w:0.55,h:0,line:{color:SLATE,width:1.5,endArrowType:"triangle",beginArrowType:"triangle"}});
  s.addShape(p.ShapeType.line,{x:8.45,y:2.6,w:0.55,h:0,line:{color:SLATE,width:1.5,endArrowType:"triangle",beginArrowType:"triangle"}});
  // MON band
  card(s,0.55,4.25,9.1,1.15,NAVY);
  s.addText("MONITORING  10.10.9.0/24",{x:0.8,y:4.38,w:5,h:0.35,fontFace:HEAD,fontSize:13,bold:true,color:GOLD,isTextBox:true,margin:0});
  s.addText("SIEM \u2014 Elasticsearch + Logstash + Kibana + ElastAlert   \u00b7   log-shipper (Filebeat, read-only)",
    {x:0.8,y:4.75,w:8.6,h:0.5,fontFace:BODY,fontSize:12,color:ICE,isTextBox:true,margin:0});
  // CA box
  card(s,9.9,4.25,2.8,1.15,"3A2E12");
  s.addText("CA (air-gapped)",{x:9.95,y:4.4,w:2.7,h:0.3,fontFace:HEAD,fontSize:12,bold:true,color:GOLD,align:"center",isTextBox:true,margin:0});
  s.addText("No network at all.\nSigns certificates; key never on the jump host.",{x:9.95,y:4.72,w:2.7,h:0.6,fontFace:BODY,fontSize:10.5,color:ICE,align:"center",isTextBox:true,margin:0});
  s.addText("Dashed idea \u2192 logs leave each box via READ-ONLY volumes to the SIEM. No network path into OT. Only fw1 & fw2 are multi-homed = the only paths between zones.",
    {x:0.55,y:5.6,w:12.15,h:0.9,fontFace:BODY,fontSize:12.5,italic:true,color:TEAL,isTextBox:true,margin:0});
})();

// =================================================================== 10 FIREWALL + ACCOUNTS
(function(){
  const s=p.addSlide(); s.background={color:WHITE}; title(s,"Firewall Policy & User Accounts"); footer(s,10);
  s.addText("Firewall policy (default DROP + log)",{x:0.6,y:1.3,w:6,h:0.35,fontFace:HEAD,fontSize:15,bold:true,color:RED,isTextBox:true,margin:0});
  const fwRows=[["fw1  corp\u2194dmz","corp \u2192 jumphost:22  \u00b7  corp \u2192 guacamole:8080"],
    ["fw2  dmz\u2194ot","jumphost \u2192 hmi:1880  \u00b7  jumphost \u2192 plc:8080  \u00b7  guac \u2192 hmi:1880"],
    ["Modbus 502","appears in NO allow rule \u2192 can never cross fw2"],
    ["OT egress","OT may never start an outbound connection"]];
  const t1=fwRows.map((r,i)=>[{text:r[0],options:{bold:true,color:i>1?RED:INK,fill:{color:ICE},valign:"middle"}},{text:r[1],options:{color:"33465B",valign:"middle"}}]);
  s.addTable(t1,{x:0.6,y:1.72,w:6.05,colW:[1.75,4.3],rowH:0.55,fontFace:BODY,fontSize:11.5,border:{type:"solid",color:LINE,pt:1},valign:"middle"});
  s.addText("User accounts (least privilege)",{x:6.95,y:1.3,w:6,h:0.35,fontFace:HEAD,fontSize:15,bold:true,color:TEAL,isTextBox:true,margin:0});
  const head=[{text:"User",options:{bold:true,color:WHITE,fill:{color:NAVY}}},{text:"May reach",options:{bold:true,color:WHITE,fill:{color:NAVY}}},{text:"Notes",options:{bold:true,color:WHITE,fill:{color:NAVY}}}];
  const accRows=[["operator1","hmi:1880","forward-only"],["engineer1","hmi + plc:8080","forward-only"],
    ["vendor1","plc:8080","JIT 1 h"],["admin1","no OT forwarding","recorded shell"]];
  const t2=[head].concat(accRows.map(r=>r.map(c=>({text:c,options:{color:INK,valign:"middle"}}))));
  s.addTable(t2,{x:6.95,y:1.72,w:5.75,colW:[1.55,2.3,1.9],rowH:0.5,fontFace:BODY,fontSize:11.5,border:{type:"solid",color:LINE,pt:1},valign:"middle"});
  card(s,0.6,4.7,12.1,1.5,ICE);
  s.addText("Auth order",{x:0.85,y:4.85,w:3,h:0.35,fontFace:HEAD,fontSize:14,bold:true,color:INK,isTextBox:true,margin:0});
  s.addText([
    {text:"Stage 1 \u2014 publickey: ",options:{bold:true,color:TEAL}},{text:"the certificate must be CA-signed, not expired, not revoked, with a matching principal.   ",options:{color:"33465B"}},
    {text:"Stage 2 \u2014 PAM/TOTP: ",options:{bold:true,color:SEA}},{text:"the 6-digit code. Fail either stage and you are out. The factors are ANDed, in order.",options:{color:"33465B"}},
  ],{x:0.85,y:5.2,w:11.6,h:0.95,fontFace:BODY,fontSize:13.5,isTextBox:true,margin:0});
})();

// =================================================================== 11 IMPLEMENTATION
(function(){
  const s=p.addSlide(); s.background={color:WHITE}; title(s,"Implementation & Technologies Used"); footer(s,11);
  const groups=[
    ["Platform & network",TEAL,["Docker + Compose (15 containers)","4 internal networks, IPv6 off","nftables firewalls + ulogd \u2192 NFLOG logs"]],
    ["Identity & access",SEA,["OpenSSH CA certificates","google-authenticator (TOTP) via PAM","JIT signing + session reaper + fail2ban","tlog recorded admin shell"]],
    ["OT targets",GOLD,["PLC: pymodbus runtime of tank.st (Modbus 502 + web 8080)","HMI: Node-RED dashboard","Guacamole (browser gateway, TOTP)"]],
    ["Detection (SIEM)",AMBER,["Elasticsearch + Logstash (grok)","Kibana dashboard","ElastAlert (11 rules + heartbeat)","Filebeat read-only log-shipper"]],
  ];
  let i=0;
  groups.forEach(g=>{ const cx=0.6+(i%2)*6.15; const cy=1.45+Math.floor(i/2)*2.55;
    card(s,cx,cy,5.95,2.35);
    s.addShape(p.ShapeType.ellipse,{x:cx+0.3,y:cy+0.28,w:0.3,h:0.3,fill:{color:g[1]}});
    s.addText(g[0],{x:cx+0.75,y:cy+0.2,w:5.0,h:0.45,fontFace:HEAD,fontSize:16,bold:true,color:INK,valign:"middle",isTextBox:true,margin:0});
    s.addText(g[2].map(t=>({text:t,options:{bullet:{code:"2022",indent:12},color:"33465B",breakLine:true,paraSpaceAfter:5}})),
      {x:cx+0.35,y:cy+0.75,w:5.35,h:1.5,fontFace:BODY,fontSize:12,isTextBox:true,margin:0}); i++; });
})();

// =================================================================== 12 TESTING
(function(){
  const s=p.addSlide(); s.background={color:WHITE}; title(s,"Testing & Evaluation \u2014 11 Attacks"); footer(s,12);
  s.addText("Each attack runs before (weak target \u2014 succeeds) and after (hardened \u2014 blocked). Prevention and detection are scored separately.",
    {x:0.6,y:1.25,w:12.1,h:0.4,fontFace:BODY,fontSize:13,italic:true,color:SLATE,isTextBox:true,margin:0});
  const head=["#","Attack","Control that stops it","Detected by"].map(h=>({text:h,options:{bold:true,color:WHITE,fill:{color:NAVY},valign:"middle"}}));
  const rows=[
    ["1","Direct corp\u2192OT bypass","fw1/fw2 default deny","firewall drop, corp\u2192OT"],
    ["2","SSH password brute force","cert+TOTP, no passwords, fail2ban",">5 failures/60s from one IP"],
    ["3","TOTP replay / guess","DISALLOW_REUSE + rate limit","repeated invalid codes"],
    ["4","SOCKS pivot (ssh -D)","AllowTcpForwarding local + PermitOpen","\u201crefused port forward\u201d"],
    ["5","SSH agent-forward hijack","AllowAgentForwarding no","/tmp/ssh-* watch"],
    ["6","Stolen key / expired cert","cert validity window","\u201cCertificate invalid: expired\u201d"],
    ["7","Vendor outside JIT window","JIT signing only in window","cert expired + no active grant"],
    ["8","Modbus 502 from jump host","fw2 allows only 1880/8080","FW2-DROP DPT=502"],
    ["9","Delete auth.log","logs shipped to SIEM in seconds","source silent \u2192 heartbeat"],
    ["10","Guacamole web brute force","Guacamole TOTP + lockout","repeated failed web logins"],
    ["11","Tunnel after JIT window","session reaper","JIT-REVOKE window_ended"],
  ];
  const body=rows.map(r=>r.map((c,ci)=>({text:c,options:{color:ci===0?TEAL:INK,bold:ci===0,valign:"middle",fill:{color:parseInt(r[0])%2?WHITE:"F4F8FC"}}})));
  s.addTable([head].concat(body),{x:0.6,y:1.75,w:12.1,colW:[0.5,3.0,4.4,4.2],rowH:0.4,fontFace:BODY,fontSize:11,border:{type:"solid",color:LINE,pt:1},valign:"middle"});
})();

// =================================================================== 13 RESULTS
(function(){
  const s=p.addSlide(); s.background={color:WHITE}; title(s,"Results & Discussion"); footer(s,13);
  const stats=[["11/11","Attacks PREVENTED",GREEN],["11/11","Attacks DETECTED",GREEN],["~23 s","Mean time to detect",TEAL],["8/8 \u00b7 6/6","Firewall \u00b7 Identity gates",SEA]];
  let x=0.6; stats.forEach(st=>{ card(s,x,1.4,2.95,1.75);
    s.addText(st[0],{x:x,y:1.55,w:2.95,h:0.85,fontFace:HEAD,fontSize:36,bold:true,color:st[2],align:"center",isTextBox:true,margin:0});
    s.addText(st[1],{x:x+0.15,y:2.42,w:2.65,h:0.6,fontFace:BODY,fontSize:12,color:"33465B",align:"center",isTextBox:true,margin:0}); x+=3.1; });
  // chart: detection time per scenario
  const ttd=[18,3,15,12,4,2,5,8,31,3,146];
  s.addChart(p.ChartType.bar,[{name:"Time to detect (s)",labels:ttd.map((_,i)=>"S"+(i+1)),values:ttd}],
    {x:0.6,y:3.4,w:7.1,h:3.4,barDir:"col",chartColors:[TEAL],showTitle:true,title:"Detection time per attack (seconds)",titleColor:INK,titleFontFace:BODY,titleFontSize:13,
     showValue:true,dataLabelPosition:"outEnd",dataLabelColor:SLATE,dataLabelFontSize:9,dataLabelFontFace:BODY,
     showLegend:false,catAxisLabelColor:SLATE,catAxisLabelFontSize:9,valAxisHidden:true,valGridLine:{style:"none"},catGridLine:{style:"none"}});
  card(s,7.95,3.4,4.75,3.4,ICE);
  s.addText("Discussion",{x:8.2,y:3.55,w:4,h:0.4,fontFace:HEAD,fontSize:15,bold:true,color:INK,isTextBox:true,margin:0});
  const d=[
    "Every control blocks its attack AND raises an alert \u2014 no blind spots.",
    "Detection is fast (most under 30 s); #11 waits ~60 s for the reaper by design.",
    "\u201cBefore\u201d on the weak target: all attacks succeed \u2014 the hardening is what changes the outcome.",
    "Positive proof: firewall drop counters move and packets are captured \u2014 not just \u201cunreachable\u201d.",
  ];
  s.addText(d.map(t=>({text:t,options:{bullet:{code:"2022",indent:14},color:"33465B",breakLine:true,paraSpaceAfter:7}})),
    {x:8.2,y:4.0,w:4.3,h:2.7,fontFace:BODY,fontSize:12,isTextBox:true,margin:0});
})();

// =================================================================== 14 DEMO (dark)
(function(){
  const s=p.addSlide(); s.background={color:NAVY};
  s.addText("LIVE DEMONSTRATION",{x:0.9,y:1.2,w:11.5,h:0.5,fontFace:BODY,fontSize:14,bold:true,color:GOLD,charSpacing:3,isTextBox:true,margin:0});
  s.addText("We run it live",{x:0.9,y:1.7,w:11.5,h:0.9,fontFace:HEAD,fontSize:36,bold:true,color:WHITE,isTextBox:true,margin:0});
  const steps=[
    "Segmentation \u2014 attacker\u2192OT is filtered; the firewall drop counter moves (positive proof).",
    "Direct bypass \u2014 corp\u2192HMI times out.",
    "Legitimate access \u2014 operator1 logs in with cert + TOTP and reaches the HMI through the tunnel.",
    "Modbus 502 \u2014 blocked by fw2 even from a shell on the jump host.",
    "The scorecard \u2014 11/11 prevented and detected; then the Kibana dashboard and the live HMI tank gauge.",
  ];
  let y=2.9;
  steps.forEach((t,i)=>{ dot(s,0.9,y,0.5,i<4?SEA:GREEN,String(i+1));
    s.addText(t,{x:1.6,y:y-0.03,w:10.8,h:0.6,fontFace:BODY,fontSize:15,color:ICE,valign:"middle",isTextBox:true,margin:0}); y+=0.72; });
  s.addText("Command:  bash integration/demo.sh      \u00b7      Dashboards:  Kibana 5601  \u00b7  HMI /ui  \u00b7  Guacamole",
    {x:0.9,y:6.75,w:11.5,h:0.4,fontFace:"Courier New",fontSize:12,color:GOLD,isTextBox:true,margin:0});
})();

// =================================================================== 15 CONCLUSION
(function(){
  const s=p.addSlide(); s.background={color:WHITE}; title(s,"Conclusion & Future Work"); footer(s,15);
  card(s,0.6,1.4,6.0,5.0,ICE);
  s.addText("Conclusion",{x:0.85,y:1.55,w:5,h:0.4,fontFace:HEAD,fontSize:17,bold:true,color:TEAL,isTextBox:true,margin:0});
  const c=[
    "One locked-down doorway is the only path from IT into OT.",
    "Two independent factors (certificate + TOTP), no passwords.",
    "Per-user least privilege; just-in-time access + session reaper.",
    "Segmentation proven with drop counters and packet captures.",
    "A separate SIEM detects every attack \u2014 11/11 prevented and detected.",
    "Aligned with NIST 800-207, IEC 62443-3-3 and NERC CIP-005.",
  ];
  s.addText(c.map(t=>({text:t,options:{bullet:{code:"2713",indent:16},color:INK,breakLine:true,paraSpaceAfter:9}})),
    {x:0.9,y:2.0,w:5.5,h:4.2,fontFace:BODY,fontSize:13.5,isTextBox:true,margin:0});
  card(s,6.85,1.4,5.85,5.0,WHITE);
  s.addText("Future work",{x:7.1,y:1.55,w:5,h:0.4,fontFace:HEAD,fontSize:17,bold:true,color:SEA,isTextBox:true,margin:0});
  const fw=[
    ["FIDO2 / hardware keys","phishing-resistant MFA beyond TOTP"],
    ["Policy engine (PDP/PEP)","dynamic, attribute-based decisions \u2014 a full NIST ZTA"],
    ["Device posture checks","verify the client before access"],
    ["Encrypted OT protocols","wrap/replace cleartext Modbus"],
    ["Append-only log store","TLS push + tamper-evident storage"],
    ["Continuous re-evaluation","re-check trust mid-session, not only at login"],
  ];
  let y=2.0;
  fw.forEach(r=>{ s.addShape(p.ShapeType.ellipse,{x:7.1,y:y+0.05,w:0.22,h:0.22,fill:{color:SEA}});
    s.addText([{text:r[0]+" \u2014 ",options:{bold:true,color:INK}},{text:r[1],options:{color:"33465B"}}],
      {x:7.45,y:y-0.07,w:5.1,h:0.5,fontFace:BODY,fontSize:13,valign:"middle",isTextBox:true,margin:0}); y+=0.72; });
})();

// =================================================================== 16 REFERENCES
(function(){
  const s=p.addSlide(); s.background={color:WHITE}; title(s,"References"); footer(s,16);
  const refs=[
    "NIST SP 800-207 (2020). Zero Trust Architecture. National Institute of Standards and Technology.",
    "IEC 62443-3-3 (2013). Industrial communication networks \u2013 System security requirements and security levels.",
    "NERC CIP-005. Cyber Security \u2013 Electronic Security Perimeter(s). North American Electric Reliability Corporation.",
    "MITRE ATT&CK for ICS. attack.mitre.org/matrices/ics.",
    "OpenSSH Project. ssh-keygen certificate authority & sshd_config (PermitOpen, AuthenticationMethods).",
    "Elastic. Elasticsearch, Logstash, Kibana, Filebeat (ELK Stack) documentation.",
    "ElastAlert2 \u2014 jertel/elastalert2. Rule-based alerting for Elasticsearch.",
    "Apache Guacamole. Clientless remote desktop gateway \u2014 TOTP extension.",
    "Node-RED, pymodbus, nftables/ulogd, fail2ban, tlog, Google Authenticator PAM \u2014 project documentation.",
  ];
  s.addText(refs.map((t,i)=>({text:"["+(i+1)+"]  "+t,options:{color:INK,breakLine:true,paraSpaceAfter:8}})),
    {x:0.65,y:1.45,w:12.0,h:5.1,fontFace:BODY,fontSize:13,isTextBox:true,margin:0});
  s.addText("Note: standard SR/clause numbers should be verified against the licensed texts before final submission.",
    {x:0.65,y:6.55,w:12,h:0.35,fontFace:BODY,fontSize:11,italic:true,color:SLATE,isTextBox:true,margin:0});
})();

// =================================================================== 17 THANKS (dark)
(function(){
  const s=p.addSlide(); s.background={color:NAVY};
  s.addText("Thank you",{x:0.9,y:2.6,w:11.5,h:1.0,fontFace:HEAD,fontSize:46,bold:true,color:WHITE,isTextBox:true,margin:0});
  s.addText("Questions & discussion",{x:0.9,y:3.7,w:11.5,h:0.6,fontFace:BODY,fontSize:20,italic:true,color:GOLD,isTextBox:true,margin:0});
  s.addText("Zero-Trust Secure Remote Access Gateway for OT  \u00b7  11/11 prevented  \u00b7  11/11 detected  \u00b7  all results from the running lab",
    {x:0.9,y:4.6,w:11.5,h:0.5,fontFace:BODY,fontSize:13,color:"9DB4CC",isTextBox:true,margin:0});
})();

p.writeFile({ fileName: "D:/CPS/submission/OT_Gateway_Presentation_AAST.pptx" }).then(f=>console.log("WROTE",f));
