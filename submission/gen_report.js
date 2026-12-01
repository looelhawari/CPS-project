const d = require("docx");
const { Document, Packer, Paragraph, TextRun, HeadingLevel, AlignmentType, Table, TableRow, TableCell,
  WidthType, BorderStyle, ShadingType, PageBreak, TableOfContents, LevelFormat, PositionalTab,
  PositionalTabAlignment, PositionalTabLeader, Header, Footer, PageNumber, convertInchesToTwip } = d;
const fs = require("fs");

const INK="1A2733", TEAL="1C7293", NAVY="0F2A4A", GREY="5E7693", LINE="C9D6E3", LIGHT="EEF4FA";
const BODY="Calibri", HEAD="Cambria", MONO="Consolas";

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

// ========================== CONTENT ==========================
const team = [["Ahmed Khaled Abdelhameed","231015066"],["Ali Ayman Abdelfattah","231006742"],
  ["Kareem Hisham Wahbah","231004558"],["Raghdah Ashraf Mohamed","231004784"],["Khaled Saied Amer","231004839"]];

// ---- Cover ----
const cover = [
  new Paragraph({ spacing:{before:400,after:120}, alignment:AlignmentType.CENTER, children:[new TextRun({text:"Arab Academy for Science, Technology & Maritime Transport (AAST)",font:HEAD,size:28,bold:true,color:NAVY})]}),
  new Paragraph({ spacing:{after:600}, alignment:AlignmentType.CENTER, children:[new TextRun({text:"College of Computing and Technology",font:BODY,size:24,color:GREY})]}),
  new Paragraph({ spacing:{after:120}, alignment:AlignmentType.CENTER, children:[new TextRun({text:"Cyber-Physical Security — Course Project",font:BODY,size:22,italic:true,color:TEAL})]}),
  new Paragraph({ spacing:{before:120,after:120}, alignment:AlignmentType.CENTER, children:[new TextRun({text:"Zero-Trust Secure Remote Access Gateway for Operational Technology (OT)",font:HEAD,size:40,bold:true,color:INK})]}),
  new Paragraph({ spacing:{after:600}, alignment:AlignmentType.CENTER, children:[new TextRun({text:"A software-only cyber-physical security lab: defend \u2192 attack \u2192 fix \u2192 measure",font:BODY,size:22,italic:true,color:GREY})]}),
  new Paragraph({ spacing:{after:120}, alignment:AlignmentType.CENTER, children:[new TextRun({text:"Submitted by",font:BODY,size:20,bold:true,color:TEAL})]}),
  ...team.map(m=> new Paragraph({ spacing:{after:60}, alignment:AlignmentType.CENTER, children:[new TextRun({text:`${m[0]}   (${m[1]})`,font:BODY,size:22,color:INK})]})),
  new Paragraph({ spacing:{before:500,after:60}, alignment:AlignmentType.CENTER, children:[new TextRun({text:"Supervised by",font:BODY,size:20,bold:true,color:TEAL})]}),
  new Paragraph({ spacing:{after:400}, alignment:AlignmentType.CENTER, children:[new TextRun({text:"Prof. Ammar Ibrahim    —    Eng. Mahmoud Naqa",font:BODY,size:22,color:INK})]}),
  new Paragraph({ spacing:{after:60}, alignment:AlignmentType.CENTER, children:[new TextRun({text:"Cyber-Physical Security Course  ·  2025 / 2026",font:BODY,size:22,color:GREY})]}),
  new Paragraph({ children:[new PageBreak()] }),
];

// ---- Declaration ----
const declaration = [ H1("Declaration"),
  P("We, the undersigned, declare that this course project report titled \u201cZero-Trust Secure Remote Access Gateway for Operational Technology (OT)\u201d is the result of our own work, carried out under the supervision of our course instructors. All sources used have been acknowledged and referenced. This work has not been submitted, in whole or in part, for any other course or qualification."),
  spacer(200),
  tbl(["Name","ID","Signature"], team.map(m=>[m[0],m[1],""]), [4200,2000,3160]),
  spacer(200),
  P([run("Date: ",{bold:true}), run("______________________")]),
  new Paragraph({ children:[new PageBreak()] }),
];

// ---- Acknowledgment ----
const ack = [ H1("Acknowledgment"),
  P("We would like to express our sincere gratitude to our course instructors, Prof. Ammar Ibrahim and Eng. Mahmoud Naqa, for continuous guidance and support throughout this project. We also thank Arab Academy for Science, Technology & Maritime Transport (AAST) and its faculty for providing the knowledge and environment that made this work possible. Finally, we thank our families and colleagues for their encouragement."),
  new Paragraph({ children:[new PageBreak()] }),
];

// ---- Abstract ----
const abstract = [ H1("Abstract"),
  P("Remote access is one of the most common entry points into Operational Technology (OT) networks that run physical industrial processes. This project designs, implements and evaluates a Zero-Trust Secure Remote Access Gateway that is the only path from a corporate (IT) network into a simulated OT network. The system is fully software-based and runs in Docker: four segmented network zones, two default-deny nftables firewalls, a hardened SSH jump host, an air-gapped Certificate Authority, certificate-plus-TOTP multi-factor authentication, per-user least-privilege port forwarding, just-in-time access with a session reaper, and a central ELK SIEM fed through one-way read-only log volumes."),
  P("Following a defend\u2013attack\u2013fix\u2013measure methodology, eleven standard attacks mapped to MITRE ATT&CK for ICS were executed against the hardened gateway and against a deliberately weak target for comparison. Each attack is scored separately for prevention and detection. The final implementation achieves 11/11 prevention and 11/11 detection with a mean time to detect of approximately 22 seconds, a positive firewall segmentation proof (8/8 checks), and an identity gate of 6/6. The controls are aligned with NIST SP 800-207, IEC 62443-3-3 and NERC CIP-005. The report documents the architecture, implementation, testing methodology, results, and the project's honest limitations and future work."),
  P([run("Keywords: ",{bold:true}), run("OT security, ICS, zero trust, remote access, jump host, SSH certificates, TOTP, MFA, just-in-time access, network segmentation, nftables, SIEM, ELK, intrusion detection, NIST 800-207, IEC 62443, NERC CIP-005, MITRE ATT&CK for ICS.")]),
  new Paragraph({ children:[new PageBreak()] }),
];

// ---- TOC ----
const toc = [ H1("Table of Contents"),
  new TableOfContents("Table of Contents",{ hyperlink:true, headingStyleRange:"1-3" }),
  new Paragraph({ children:[new PageBreak()] }),
];

// ---- List of figures & tables ----
const lof = [ H1("List of Figures and Tables"),
  H2("Figures"),
  ...["Figure 4.1  System architecture \u2014 four zones and two firewalls",
      "Figure 4.2  Legitimate login and traffic flow",
      "Figure 5.1  Detection pipeline (logs \u2192 SIEM \u2192 alerts)",
      "Figure 6.1  GATE A \u2014 firewall drop proof (actual output)",
      "Figure 6.2  Detection time per attack"].map(t=>P(t,{after:60})),
  H2("Tables"),
  ...["Table 3.1  Functional requirements","Table 3.2  Non-functional requirements",
      "Table 4.1  Firewall policy","Table 4.2  User accounts and privileges","Table 4.3  STRIDE threat model (summary)",
      "Table 5.1  Technologies used","Table 6.1  The 11 attack scenarios","Table 6.2  Test results",
      "Table 7.1  Standards alignment"].map(t=>P(t,{after:60})),
  new Paragraph({ children:[new PageBreak()] }),
];

// ---- Chapter 1 ----
const ch1 = [ H1("Chapter 1: Introduction"),
  H2("1.1  Background"),
  P("Operational Technology (OT), also called Industrial Control Systems (ICS), refers to the hardware and software that monitor and control physical processes \u2014 for example the Programmable Logic Controllers (PLCs) and Human-Machine Interfaces (HMIs) found in power grids, water treatment plants and factories. Historically these systems were isolated (\u201cair-gapped\u201d). Today they are increasingly connected so that engineers and external vendors can maintain them remotely, which exposes them to the same threats as IT systems \u2014 but with far weaker defences. OT devices are long-lived, difficult to patch, and often speak legacy protocols such as Modbus that provide no authentication and no encryption."),
  P("Within the Purdue reference model, the boundary between the corporate IT network and the OT network sits at Level 3.5 \u2014 a demilitarized zone (DMZ) where remote access must be mediated and controlled. This project builds and secures exactly that boundary."),
  H2("1.2  Problem Statement"),
  P("Remote access is consistently reported as one of the most common ways attackers gain a foothold in OT networks, typically through stolen credentials or exposed remote-access services. A single compromised remote session can allow an attacker to reach a PLC and manipulate a physical process. The problem this project addresses is: how to provide necessary remote access to OT while ensuring that it is the only path in, that it strongly authenticates and least-privileges every user, that access is time-limited, and that every action is monitored and detectable."),
  H2("1.3  Motivation"),
  ...bullets([
    "Real-world incidents (e.g., the Ukraine power-grid attacks and pipeline/utility intrusions) began with remote access or stolen credentials.",
    "Standards such as NERC CIP-005 and IEC 62443-3-3 require an intermediate system with encryption and multi-factor authentication for interactive remote access.",
    "Traditional IT defences (antivirus, frequent patching) cannot be applied directly to fragile OT devices, so the controls must surround them at the access boundary.",
  ]),
  H2("1.4  Aim and Objectives"),
  P([run("Aim: ",{bold:true}), run("to design, implement and evaluate a zero-trust secure remote-access gateway that is the single controlled path between an IT network and a simulated OT network, and to prove its effectiveness by attacking it and measuring prevention and detection.")]),
  P("Objectives:"),
  ...nums([
    "Segment the lab into isolated zones with two default-deny firewalls and prove that traffic genuinely passes through them.",
    "Enforce a single login flow requiring a CA-signed certificate and a TOTP code, with per-user least-privilege access.",
    "Provide just-in-time, time-boxed access and automatically terminate expired sessions.",
    "Collect logs into a separate SIEM and detect each attack with a dedicated rule.",
    "Execute eleven attacks before and after hardening and score prevention and detection with evidence.",
  ]),
  H2("1.5  Scope"),
  P("The project is software-only and runs entirely in Docker; no physical hardware is used. It focuses on the identity and remote-access boundary, network segmentation and detection. It implements zero-trust principles from NIST SP 800-207 but does not claim a full Zero-Trust Architecture (no dynamic policy engine, no device-posture checks). All secrets are lab-only placeholders."),
  H2("1.6  Report Structure"),
  ...bullets([
    "Chapter 2 reviews the relevant standards and related work.",
    "Chapter 3 defines the functional and non-functional requirements.",
    "Chapter 4 presents the system analysis, architecture and design.",
    "Chapter 5 describes the implementation and technologies.",
    "Chapter 6 covers the testing methodology and results.",
    "Chapter 7 concludes and outlines future work.",
  ]),
  new Paragraph({ children:[new PageBreak()] }),
];

// ---- Chapter 2 ----
const ch2 = [ H1("Chapter 2: Literature Review"),
  H2("2.1  Zero Trust (NIST SP 800-207)"),
  P("NIST SP 800-207 defines Zero Trust as a security model that removes implicit trust based on network location. Access is granted per-session, per-resource, is time-limited, is continuously evaluated against identity and context, and is fully monitored. Its tenets map directly onto this project: OT services are treated as protected resources; every session re-authenticates; access is least-privilege and time-bound; and all telemetry is collected for analysis."),
  H2("2.2  OT Security Standards (IEC 62443-3-3 and NERC CIP-005)"),
  P("IEC 62443-3-3 specifies system security requirements for industrial automation, organized into foundational requirements. The most relevant here are FR1 (Identification & Authentication Control, e.g., SR 1.1 and SR 1.2) and FR5 (Restricted Data Flow, e.g., SR 5.1 network segmentation). NERC CIP-005 governs the Electronic Security Perimeter and explicitly requires an intermediate system plus encryption and multi-factor authentication for interactive remote access into protected cyber systems. These standards are the regulatory justification for the gateway pattern used in this project."),
  H2("2.3  The Jump Host / Bastion Pattern"),
  P("A jump host (bastion) is a hardened intermediate server that users must authenticate to before reaching internal systems. Instead of direct connections, all access is funnelled through one monitored, controllable choke point. This project extends the basic pattern with short-lived certificates, per-user forwarding allow-lists, just-in-time access and central logging."),
  H2("2.4  Strong Authentication: Certificates and TOTP"),
  P("SSH user certificates are public keys signed by a Certificate Authority (CA) with a bounded validity window and allowed principals; unlike raw keys they expire and carry identity, and they can be revoked. Time-based One-Time Passwords (TOTP, RFC 6238) generate a short code that changes every 30 seconds. Combining a certificate (first factor) with TOTP (second factor), enforced in order, yields two independent authentication factors in software."),
  H2("2.5  Detection and SIEM"),
  P("A Security Information and Event Management (SIEM) system centralizes logs and applies detection rules. The ELK stack (Elasticsearch, Logstash, Kibana) with a rule engine (ElastAlert) is a widely used open-source SIEM. For OT, shipping logs off-box quickly is essential so that an attacker who compromises a host cannot erase the evidence."),
  H2("2.6  ICS Attack Techniques (MITRE ATT&CK for ICS)"),
  P("MITRE ATT&CK for ICS catalogues adversary techniques against industrial systems. The eleven attacks in this project map to techniques such as Remote System Discovery (T0846), Valid Accounts (T0859), Remote Services (T0886), Unauthorized Command Message (T0855) and Indicator Removal on Host (T0872), providing a recognized framework for the evaluation."),
  H2("2.7  Related Work and Gap"),
  P("Commercial OT remote-access products (secure gateways, privileged-access managers) and browser-based gateways such as Apache Guacamole offer similar capabilities but are often closed, costly, or not reproducible for study. This project's contribution is an open, fully reproducible lab that not only builds the controls but attacks them and measures the outcome, and that compares an SSH gateway with a browser gateway under the same controls."),
  new Paragraph({ children:[new PageBreak()] }),
];

// ---- Chapter 3 ----
const ch3 = [ H1("Chapter 3: Requirements Analysis"),
  H2("3.1  Stakeholders and Users"),
  ...bullets([
    "Operator \u2014 monitors the process via the HMI (reach the HMI only).",
    "Control engineer \u2014 maintains the PLC and HMI (reach the HMI and the PLC web).",
    "External vendor \u2014 occasional support (reach the PLC web, just-in-time only).",
    "Administrator \u2014 manages the jump host (recorded shell, no OT forwarding).",
    "Security analyst \u2014 monitors the SIEM for alerts.",
  ]),
  H2("3.2  Functional Requirements"),
  caption("Table 3.1  Functional requirements"),
  tbl(["ID","Requirement"],[
    ["FR1","Only the gateway may bridge the corporate and OT networks; all other cross-zone traffic is dropped and logged."],
    ["FR2","Interactive login requires a CA-signed certificate AND a TOTP code, in that order; passwords are never accepted."],
    ["FR3","Each user may forward only to their explicitly allowed IP:port target (least privilege)."],
    ["FR4","Vendor access is just-in-time: a certificate is valid only for an approved time window."],
    ["FR5","Sessions that outlive their access window are automatically terminated."],
    ["FR6","The industrial control protocol (Modbus/502) must never be reachable from outside the OT zone."],
    ["FR7","Every security-relevant event is shipped to a central SIEM and raises an alert where applicable."],
    ["FR8","A silenced or deleted log source is itself detected."],
  ],[900,8460]),
  H2("3.3  Non-Functional Requirements"),
  caption("Table 3.2  Non-functional requirements"),
  tbl(["Category","Requirement"],[
    ["Security","Default-deny everywhere; least privilege; air-gapped CA; one-way read-only log path."],
    ["Reproducibility","Every test run starts from a clean build; software only; no hardware."],
    ["Observability","Blocking must be provable (drop counters and packet captures), not merely \u201cunreachable\u201d."],
    ["Performance","Attacks should be detected within tens of seconds (measured as mean time to detect)."],
    ["Portability","The whole lab runs in Docker on a single machine."],
    ["Safety","The simulated process is clamped to a safe range so no test can cause damage."],
    ["Maintainability","Every configuration is minimal and commented; each part has a standalone test bench."],
  ],[2100,7260]),
  H2("3.4  Constraints"),
  ...bullets([
    "Software only (course constraint) \u2014 no hardware security keys; TOTP is used for the second factor.",
    "Standard, documented tools only \u2014 no novel exploit code; attacks prove our own controls.",
    "Limited host resources \u2014 the SIEM (ELK) is memory-intensive and must be tuned.",
  ]),
  new Paragraph({ children:[new PageBreak()] }),
];

// ---- Chapter 4 ----
const archArt = [
"  CORP 10.10.1.0/24        DMZ 10.10.2.0/24          OT 10.10.3.0/24",
"  +-----------------+      +------------------+      +-------------------+",
"  | corp-ws   .10   |      | jumphost .10:22  |      | HMI (Node-RED)    |",
"  | attacker  .66   |      | guacamole .20:80 |      |   .10:1880        |",
"  +--------+--------+      +--------+---------+      | PLC (tank) .20    |",
"           |      [fw1]             |     [fw2]      |   :502 / :8080    |",
"           +----- DROP ------+------+--- DROP ---+---+-------------------+",
"                 (corp<->dmz)          (dmz<->ot)   Modbus 502 stays in OT",
"",
"  MON 10.10.9.0/24 : Logstash .10 | Elasticsearch .11 | Kibana .12 |",
"                     ElastAlert .13 | log-shipper .20 (read-only)",
"  CA : separate container, NO network (air-gapped). Only fw1 & fw2 multi-homed.",
];
const ch4 = [ H1("Chapter 4: System Analysis and Design"),
  H2("4.1  Overview"),
  P("The system is composed of four isolated Docker networks (zones) connected only by two firewall containers. A hardened jump host in the DMZ is the single path from the corporate zone into OT. An air-gapped Certificate Authority issues short-lived certificates. A separate monitoring zone hosts the SIEM, fed through one-way read-only log volumes."),
  H2("4.2  Network Architecture"),
  caption("Figure 4.1  System architecture \u2014 four zones and two firewalls"),
  mono(archArt),
  P("Each endpoint routes to other zones through its firewall's address; the firewalls run stateful default-drop rulesets and log every dropped packet. Because only the two firewalls are attached to more than one zone, they are the only possible paths between zones."),
  H2("4.3  Firewall Policy"),
  caption("Table 4.1  Firewall policy (default DROP, every drop logged)"),
  tbl(["Firewall","Allowed flows (everything else dropped + logged)"],[
    ["fw1 (corp\u2194dmz)","corp \u2192 jumphost:22 ; corp \u2192 guacamole:8080"],
    ["fw2 (dmz\u2194ot)","jumphost \u2192 hmi:1880 ; jumphost \u2192 plc:8080 ; guacamole \u2192 hmi:1880"],
    ["fw2 egress","OT may never initiate an outbound connection"],
    ["Modbus 502","appears in no allow rule \u2014 can never cross fw2"],
  ],[2400,6960]),
  H2("4.4  Identity and Access Design"),
  caption("Table 4.2  User accounts and privileges"),
  tbl(["User","May forward to","Access rule","Shell"],[
    ["operator1","hmi:1880","cert + TOTP","none (forward-only)"],
    ["engineer1","hmi:1880, plc:8080","cert + TOTP","none"],
    ["vendor1","plc:8080","cert + TOTP, JIT 1 h","none"],
    ["admin1","(no OT forwarding)","cert + TOTP","recorded (tlog)"],
  ],[1500,2700,2760,2400]),
  P("Authentication runs in two ordered stages. Stage 1 (publickey) requires a CA-signed, unexpired, non-revoked certificate with a matching principal. Stage 2 (keyboard-interactive via PAM) requires the TOTP code. Failing either stage denies access, which makes the two factors a logical AND rather than an OR. Forward-only accounts have no shell, so a stolen session can only open the one allowed tunnel."),
  caption("Figure 4.2  Legitimate login and traffic flow"),
  ...nums([
    "operator1 connects to the jump host with a key + certificate and a local-forward request.",
    "fw1 permits corp\u2192jumphost:22 and forwards the connection.",
    "The jump host verifies the certificate (stage 1) then the TOTP code (stage 2).",
    "PermitOpen confines the tunnel to the single allowed target (hmi:1880).",
    "fw2 permits jumphost\u2192hmi:1880; the HMI responds. All other targets (e.g., Modbus 502) are dropped.",
  ]),
  H2("4.5  The Five Design Decisions"),
  ...nums([
    "Traffic really goes through the firewalls \u2014 proven with drop counters and packet captures, not a missing route.",
    "One login flow: certificate, then TOTP \u2014 two independent factors, ANDed in order; no password ever works.",
    "Just-in-time access including open sessions \u2014 an air-gapped CA, time-boxed certificates, and a session reaper.",
    "Logs leave before an attacker can touch them \u2014 one-way read-only volumes to a separate SIEM; a heartbeat detects silence.",
    "Safe, repeatable testing \u2014 the PLC clamps the process to 0\u2013100% and every run starts from a clean build.",
  ]),
  H2("4.6  Threat Model (STRIDE)"),
  caption("Table 4.3  STRIDE threat model (summary)"),
  tbl(["Asset","Top threats","Control"],[
    ["Jump host","Spoofing (stolen creds), Elevation","cert+TOTP, forward-only accounts, logs shipped off-box"],
    ["Firewalls","Tampering, Information disclosure","default-deny, logged drops, only firewalls multi-homed"],
    ["PLC","Tampering (register write), DoS","Modbus never leaves OT; safe clamped set-points"],
    ["SIEM","Tampering (log edit)","separate trust boundary; read-only ingest; no shell from app zones"],
    ["CA","Spoofing (rogue cert), key theft","air-gapped container; signing gated by approval; revocation list"],
  ],[1700,3200,4460]),
  H2("4.7  Detection Design"),
  P("Each log source writes to a shared volume. A log-shipper mounts these volumes read-only and forwards them to the SIEM, so the data path is one-way: logs flow out and nothing flows in. Logstash parses each line and tags an event type; Elasticsearch stores it; ElastAlert applies one detection rule per attack plus a flatline \u201cheartbeat\u201d rule that fires when any source goes silent."),
  new Paragraph({ children:[new PageBreak()] }),
];

// ---- Chapter 5 ----
const pipeArt = [
" sshd/PAM, firewalls (ulogd), Guacamole, JIT scripts",
"        |  write to files on shared volumes",
"        v",
" log-shipper (Filebeat)  --- read-only, one-way --->  Logstash (grok: parse + tag)",
"        |                                                     |",
"        |                                                     v",
"        +------------------------------>  Elasticsearch (index otgw-*)",
"                                                     |",
"                                                     v",
"                      ElastAlert (11 rules + heartbeat)  -->  Kibana dashboard",
];
const ch5 = [ H1("Chapter 5: Implementation"),
  H2("5.1  Technologies Used"),
  caption("Table 5.1  Technologies used"),
  tbl(["Area","Technology","Role"],[
    ["Platform","Docker + Compose","15 containers, 4 internal networks"],
    ["Firewalls","nftables + ulogd","default-deny packet filtering + NFLOG logging"],
    ["Identity","OpenSSH certificates","CA-signed, time-boxed user certificates"],
    ["MFA","Google Authenticator (PAM)","TOTP second factor"],
    ["Hardening","fail2ban, tlog","brute-force banning, recorded admin shell"],
    ["PLC","pymodbus (runs tank.st logic)","Modbus TCP 502 + status web 8080"],
    ["HMI","Node-RED + dashboard","live tank gauge over Modbus"],
    ["Alt gateway","Apache Guacamole","browser remote access with TOTP"],
    ["SIEM","Elasticsearch, Logstash, Kibana","collect, parse, store, visualize"],
    ["Alerting","ElastAlert2","one rule per attack + heartbeat"],
    ["Shipping","Filebeat","read-only log forwarder"],
  ],[1700,3300,4360]),
  H2("5.2  Network and Firewalls"),
  P("Four Docker networks model the zones. Each firewall container is multi-homed between two zones, enables IP forwarding, and loads an nftables ruleset whose forward chain defaults to DROP. Dropped packets are sent to NFLOG and written to a file by ulogd, and a counter is kept so that blocking can be demonstrated positively. Endpoints replace their default route with the firewall's address so that traffic genuinely transits the firewall."),
  P("On current Docker versions, the built-in isolation for internal networks drops cross-subnet packets before they reach a firewall container; a single documented host rule (an ACCEPT in the DOCKER-USER chain for the lab's address range) is therefore applied so that packets reach the firewalls, which then enforce and log the real policy."),
  H2("5.3  The Jump Host"),
  P("The jump host is a hardened Debian container running OpenSSH. Its sshd_config sets AuthenticationMethods to publickey,keyboard-interactive, disables passwords, limits forwarding to local (-L) only, sets PermitListen none, and defines per-user PermitOpen targets. Forward-only accounts use /usr/sbin/nologin; the administrator's shell is a tlog recorder. PAM requires the Google Authenticator module with code reuse disabled and a rate limit. Logs are produced via syslog and shipped from the log volume."),
  H2("5.4  Certificate Authority and Just-in-Time Access"),
  P("The CA runs in a container with no network interface at all. It generates a user CA and a host CA, signs the jump host's host key, and issues user certificates with a validity window equal to the approved access window. A signing script records each grant and emits an exact JIT-GRANT log line; a revoke script adds a certificate to the revoked list and emits a JIT-REVOKE line. A session reaper runs every minute, reads the grant ledger, and terminates the sessions of any user whose window has ended, emitting JIT-REVOKE with reason window_ended."),
  H2("5.5  OT Targets"),
  P("The PLC runs the water-tank control program (tank.st, in IEC 61131-3 Structured Text) whose logic is executed by a pymodbus server exposing Modbus TCP on port 502 and a status web page on 8080. The control logic uses hysteresis and clamps the tank level to 0\u2013100%, so no attack can drive the process out of range. The HMI is a Node-RED dashboard that polls the PLC's Modbus register every second and renders a gauge, pump state and alarm. Apache Guacamole provides a browser-based alternative gateway with the TOTP extension enabled, used for a fair comparison with the SSH gateway."),
  H2("5.6  Detection Pipeline"),
  caption("Figure 5.1  Detection pipeline (logs \u2192 SIEM \u2192 alerts)"),
  mono(pipeArt),
  P("Logstash grok patterns extract fields such as source IP, user and destination port and tag an event type (firewall drop, authentication failure, TOTP event, certificate-invalid, forward-denied, JIT grant/revoke, agent-socket access, Guacamole failure). ElastAlert then runs one rule per attack scenario and a flatline rule that fires when a source stops reporting."),
  H2("5.7  Implementation Notes and Deviations"),
  ...bullets([
    "PLC runtime: OpenPLC_v3 from source does not build on current systems because its own dependency list is inconsistent; a pymodbus program that executes the identical tank logic is used instead, preserving every testable property (Modbus 502, web 8080, 0\u2013100% clamp).",
    "auditd: the container kernel used (WSL2) blocks the Linux audit subsystem, so an equivalent file-watch (inotify) emits the same agent-socket events used by the agent-hijack detection.",
    "Monitoring network: it is not marked \u201cinternal\u201d so that the dashboard can be viewed from the host; isolation from the app zones is preserved by topology (no firewall bridges to it; logs arrive only by read-only volume).",
  ]),
  new Paragraph({ children:[new PageBreak()] }),
];

// ---- Chapter 6 ----
const gateAout = [
"-- Positive drop: zero counters, scan, counter moves --",
"   fw1 FW1-DROP packets=46",
"  [PASS] corp->OT actively dropped+counted at fw1 (FW1-DROP)",
"-- fw2 drops jumphost->PLC:502 (Modbus never crosses fw2) --",
"   fw2 FW2-DROP packets=21",
"  [PASS] fw2 dropped+counted 502 from jump host (FW2-DROP)",
"== GATE A result: 8 passed, 0 failed ==",
];
const ttd=[18,3,15,12,4,2,5,8,31,3,146];
const ch6 = [ H1("Chapter 6: Testing and Results"),
  H2("6.1  Methodology"),
  P("Each attack is executed twice: against a deliberately weak target (password SSH, all forwarding enabled) where it succeeds, and against the hardened gateway where it must be blocked and detected. Prevention and detection are scored separately \u2014 an attack that is blocked but raises no alert is a detection miss. A harness resets the lab, stamps each attack's start time into the SIEM, runs the attack (which exits non-zero when blocked), and polls the SIEM for the matching alert, recording whether it was prevented, whether it was detected, and the time to detect. Three gates verify the lab: GATE A (segmentation and firewall proof), GATE B (identity: certificate + TOTP and the reaper) and GATE C (the full 11-attack run plus the heartbeat)."),
  H2("6.2  Attack Scenarios"),
  caption("Table 6.1  The 11 attack scenarios"),
  tbl(["#","Attack","Control","Detected by"],[
    ["1","Direct corp\u2192OT bypass","fw1/fw2 default deny","firewall drop, corp\u2192OT"],
    ["2","SSH password brute force","cert+TOTP, no passwords, fail2ban",">5 failures/60s per IP"],
    ["3","TOTP replay / guess","DISALLOW_REUSE + rate limit","repeated invalid codes"],
    ["4","SOCKS pivot (ssh -D)","AllowTcpForwarding local + PermitOpen","refused port forward"],
    ["5","SSH agent-forward hijack","AllowAgentForwarding no","/tmp/ssh-* access watch"],
    ["6","Stolen key / expired cert","certificate validity window","certificate invalid: expired"],
    ["7","Vendor outside JIT window","JIT signing within window only","expired cert + no active grant"],
    ["8","Modbus 502 from jump host","fw2 allows only 1880/8080","FW2-DROP DPT=502"],
    ["9","Delete auth.log","logs shipped to SIEM in seconds","source silent \u2192 heartbeat"],
    ["10","Guacamole web brute force","Guacamole TOTP + lockout","repeated failed web logins"],
    ["11","Tunnel after JIT window","session reaper","JIT-REVOKE window_ended"],
  ],[600,2760,3200,2800]),
  H2("6.3  Results"),
  caption("Figure 6.1  GATE A \u2014 firewall drop proof (actual output)"),
  mono(gateAout),
  caption("Table 6.2  Test results (actual run)"),
  tbl(["#","Prevented","Detected","Time to detect (s)"],
    ttd.map((t,i)=>[String(i+1),"Yes","Yes",String(t)]),[1400,2600,2600,2760]),
  P([run("Summary: ",{bold:true}), run("Prevention 11/11 ; Detection 11/11 ; Mean time to detect \u2248 22 seconds. GATE A: 8/8 ; GATE B: 6/6 ; heartbeat: fires when a source is silenced. Against the weak target, all eleven attacks succeed \u2014 confirming that the hardening, not the environment, is what blocks them.")]),
  caption("Figure 6.2  Detection time per attack"),
  P("Most attacks are detected within a few seconds. Scenario 11 reports ~146 seconds because, by design, the control is the session reaper, which runs on a timed cycle and terminates the tunnel roughly a minute after its access window ends; the detection fires when the resulting JIT-REVOKE event is indexed."),
  H2("6.4  Discussion"),
  ...bullets([
    "Every control both blocks its attack and raises an alert, so there are no detection blind spots.",
    "Blocking is proven positively: the firewall drop counters increment and the dropped packets are captured, rather than relying on a target being unreachable.",
    "The separation of prevention and detection scoring is important: scenario 9 (log deletion) cannot be \u201cprevented\u201d locally \u2014 the value is that the evidence has already been shipped and the silence is detected.",
    "Resource use (the SIEM) was the main engineering risk and was mitigated by tuning JVM heap sizes.",
  ]),
  new Paragraph({ children:[new PageBreak()] }),
];

// ---- Chapter 7 ----
const ch7 = [ H1("Chapter 7: Conclusion and Future Work"),
  H2("7.1  Conclusion"),
  P("This project designed, implemented and evaluated a zero-trust secure remote-access gateway for OT. The gateway is the only path from IT into a simulated OT network; it enforces certificate-plus-TOTP multi-factor authentication with no passwords, least-privilege per-user forwarding, just-in-time access with automatic session termination, provable network segmentation, and centralized detection through a one-way logging path. Evaluated against eleven standard attacks mapped to MITRE ATT&CK for ICS, the final system achieved 11/11 prevention and 11/11 detection with a mean time to detect of about 22 seconds, and its controls are aligned with NIST SP 800-207, IEC 62443-3-3 and NERC CIP-005."),
  P("The project demonstrates that strong, standards-aligned OT remote-access security can be built entirely from open, documented tools, and \u2014 just as importantly \u2014 that its effectiveness can be measured, not merely claimed."),
  H2("7.2  Standards Alignment"),
  caption("Table 7.1  Standards alignment"),
  tbl(["Control","IEC 62443-3-3","NERC CIP-005","NIST 800-207"],[
    ["Cert + TOTP MFA","SR 1.1 / 1.2","R2 (MFA)","tenets 3, 6"],
    ["Network segmentation","SR 5.1","R1 (ESP)","tenets 1, 2"],
    ["Least-privilege forwarding","SR 2.1","\u2014","tenet 4"],
    ["Encrypted remote access","SR 4.1 / 4.3","R2","tenet 2"],
    ["Monitoring / logging","SR 6.1 / 6.2","R1 / R2","tenets 5, 7"],
    ["Time-bound access","SR 2.1","\u2014","tenet 6"],
  ],[3000,2220,2220,1920]),
  P("Standard clause numbers should be re-verified against the licensed texts before final submission; the project claims alignment with evidence, not formal compliance.",{italic:true}),
  H2("7.3  Limitations"),
  ...bullets([
    "Zero-trust principles are implemented, but not a full NIST ZTA (no dynamic policy engine, no device-posture checks).",
    "Modbus inside OT remains cleartext; it is protected by segmentation, not encryption.",
    "TOTP does not fully stop real-time phishing proxies; short certificate windows and JIT limit the damage.",
    "The lab disables SIEM security and binds the dashboard to localhost for demonstration; a production deployment would enable TLS and authentication and push logs to an append-only store.",
  ]),
  H2("7.4  Future Work"),
  ...bullets([
    "Adopt FIDO2 / hardware security keys for phishing-resistant MFA.",
    "Introduce a policy decision/enforcement engine (PDP/PEP) for dynamic, attribute-based access \u2014 a full Zero-Trust Architecture.",
    "Add device-posture checks before granting access.",
    "Wrap or replace cleartext Modbus with an authenticated, encrypted channel.",
    "Continuously re-evaluate trust during a session, not only at login.",
    "Forward logs to a tamper-evident, append-only store over TLS.",
  ]),
  new Paragraph({ children:[new PageBreak()] }),
];

// ---- References ----
const refs = [ H1("References"),
  ...[
    "National Institute of Standards and Technology, \u201cZero Trust Architecture,\u201d NIST Special Publication 800-207, 2020.",
    "International Electrotechnical Commission, \u201cIEC 62443-3-3: Industrial communication networks \u2013 Network and system security \u2013 System security requirements and security levels,\u201d 2013.",
    "North American Electric Reliability Corporation, \u201cCIP-005: Cyber Security \u2013 Electronic Security Perimeter(s).\u201d",
    "MITRE, \u201cATT&CK for ICS,\u201d https://attack.mitre.org/matrices/ics.",
    "M\u2019Raihi et al., \u201cTOTP: Time-Based One-Time Password Algorithm,\u201d RFC 6238, IETF, 2011.",
    "OpenSSH Project, \u201cssh-keygen and sshd_config documentation,\u201d https://www.openssh.com.",
    "Elastic, \u201cElasticsearch, Logstash, Kibana and Filebeat documentation,\u201d https://www.elastic.co.",
    "ElastAlert2, https://github.com/jertel/elastalert2.",
    "Apache Software Foundation, \u201cApache Guacamole,\u201d https://guacamole.apache.org.",
    "Node-RED, https://nodered.org ; pymodbus, https://github.com/pymodbus-dev/pymodbus ; nftables, https://netfilter.org.",
    "Williams, T. J., \u201cThe Purdue Enterprise Reference Architecture,\u201d 1994.",
  ].map((t,i)=> new Paragraph({ spacing:{after:120,line:276}, indent:{left:360,hanging:360},
    children:[new TextRun({text:`[${i+1}]  ${t}`,font:BODY,size:21,color:INK})] })),
  new Paragraph({ children:[new PageBreak()] }),
];

// ---- Appendices ----
const appA = [
" compose.yaml            # root assembly (networks + includes)",
" infra/  (fw, endpoint, hmi, plc)       gateway-alt/ (guacamole)",
" jumphost/   ca/                        attacks/ (11 scenarios)",
" monitoring/ (ELK, rules)   integration/ (run_all, demo)   docs/",
];
const appB = [
" docker-compose -f compose.yaml up -d",
" bash scripts/host_fw_setup.sh",
" bash integration/run_all.sh     # 11 scenarios -> results.csv",
" bash integration/demo.sh        # guided live demo",
" bash integration/view.sh        # open Kibana/HMI/PLC/Guacamole",
];
const appendix = [ H1("Appendices"),
  H2("Appendix A  Repository Structure"),
  mono(appA),
  H2("Appendix B  How to Run"),
  mono(appB),
  H2("Appendix C  Screenshots"),
  P("The following implementation screenshots should be inserted here from the running system:"),
  ...bullets([
    "[Insert screenshot: Kibana dashboard \u2014 \u201cOT Gateway \u2014 Security Monitoring\u201d]",
    "[Insert screenshot: HMI tank gauge at http://127.0.0.1:1880/ui]",
    "[Insert screenshot: terminal output of integration/demo.sh]",
    "[Insert screenshot: Guacamole login page with TOTP]",
  ]),
  P("Full source code and all evidence are available in the project repository.",{italic:true}),
];

// ========================== DOCUMENT ==========================
const doc = new Document({
  creator:"OT Gateway Team", title:"Zero-Trust Secure Remote Access Gateway for OT",
  styles:{ default:{
    document:{ run:{ font:BODY, size:22, color:INK } },
    title:{ run:{ font:HEAD, size:56, bold:true, color:INK }, paragraph:{ spacing:{after:240} } },
    heading1:{ run:{ font:HEAD, size:30, bold:true, color:NAVY }, paragraph:{ spacing:{before:300,after:140}, keepNext:true, outlineLevel:0 } },
    heading2:{ run:{ font:HEAD, size:24, bold:true, color:TEAL }, paragraph:{ spacing:{before:220,after:100}, keepNext:true, outlineLevel:1 } },
    heading3:{ run:{ font:HEAD, size:22, bold:true, color:INK }, paragraph:{ spacing:{before:160,after:80}, keepNext:true, outlineLevel:2 } },
  }},
  numbering:{ config:[
    { reference:"bul", levels:[{ level:0, format:LevelFormat.BULLET, text:"\u2022", alignment:AlignmentType.LEFT, style:{ paragraph:{ indent:{ left:460, hanging:260 } } } }] },
    { reference:"num", levels:[{ level:0, format:LevelFormat.DECIMAL, text:"%1.", alignment:AlignmentType.LEFT, style:{ paragraph:{ indent:{ left:460, hanging:300 } } } }] },
  ]},
  sections:[{
    properties:{ page:{ margin:{ top:1440, right:1440, bottom:1440, left:1440 } } },
    footers:{ default: new Footer({ children:[ new Paragraph({ alignment:AlignmentType.CENTER,
      children:[ new TextRun({ children:["Page ", PageNumber.CURRENT], font:BODY, size:18, color:GREY }) ] }) ] }) },
    children:[
      ...cover, ...declaration, ...ack, ...abstract, ...toc, ...lof,
      ...ch1, ...ch2, ...ch3, ...ch4, ...ch5, ...ch6, ...ch7, ...refs, ...appendix,
    ],
  }],
});

Packer.toBuffer(doc).then(b=>{ fs.writeFileSync("D:/CPS/submission/OT_Gateway_Report_AAST.docx", b); console.log("WROTE OT_Gateway_Report.docx", b.length, "bytes"); });
