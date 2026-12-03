using System;
using System.Diagnostics;
using System.IO;

class Launcher
{
    static string repo, brepo, bash;

    static void Main()
    {
        Console.Title = "OT Zero-Trust Gateway - Control Panel";
        try { Console.ForegroundColor = ConsoleColor.Cyan; } catch { }

        // Locate the project folder: prefer the exe's own folder, else D:\CPS.
        repo = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
        if (!File.Exists(Path.Combine(repo, "compose.yaml")))
        {
            if (File.Exists(@"D:\CPS\compose.yaml")) repo = @"D:\CPS";
        }
        brepo = repo.Replace('\\', '/');

        // Locate Git Bash.
        string[] cand = {
            @"C:\Program Files\Git\bin\bash.exe",
            @"D:\Program Files\Git\bin\bash.exe",
            @"C:\Program Files (x86)\Git\bin\bash.exe"
        };
        foreach (var c in cand) if (File.Exists(c)) { bash = c; break; }
        if (bash == null)
        {
            Console.WriteLine("ERROR: Git Bash not found. Install 'Git for Windows'.");
            Console.ReadLine(); return;
        }

        while (true)
        {
            Cls();
            Console.WriteLine("============================================================");
            Console.WriteLine("   OT ZERO-TRUST GATEWAY  -  Control Panel");
            Console.WriteLine("   Arab Academy (AAST) - Cyber-Physical Security project");
            Console.WriteLine("============================================================");
            Console.WriteLine("   Project folder: " + repo);
            Console.WriteLine();
            Console.WriteLine("   SETUP");
            Console.WriteLine("     1.  START the lab      (up + firewall rule + viewers)");
            Console.WriteLine("     2.  OPEN the 4 web apps in the browser");
            Console.WriteLine();
            Console.WriteLine("   DEMO / ATTACKS");
            Console.WriteLine("     3.  LIVE DEMO          (segmentation, login, modbus, score)");
            Console.WriteLine("     4.  RUN 11 ATTACKS  +  show the mitigation for each");
            Console.WriteLine("     5.  RUN 11 ATTACKS  ->  scorecard (results.csv)");
            Console.WriteLine("     6.  RUN ONE ATTACK     (pick 01..11)");
            Console.WriteLine();
            Console.WriteLine("   PROOFS");
            Console.WriteLine("     7.  GATE A   (firewall / segmentation proof)");
            Console.WriteLine("     8.  GATE B   (certificate + TOTP + session reaper)");
            Console.WriteLine();
            Console.WriteLine("   SHUTDOWN");
            Console.WriteLine("     9.  STOP the web viewers");
            Console.WriteLine("    10.  STOP the lab");
            Console.WriteLine("     0.  Exit");
            Console.WriteLine("============================================================");
            Console.Write("   Choose a number and press Enter:  ");
            string ch = (Console.ReadLine() ?? "").Trim();

            switch (ch)
            {
                case "1":
                    Run("echo '--- starting 15 containers (1-2 min first time) ---'; docker-compose -f compose.yaml up -d; echo '--- host firewall rule ---'; bash scripts/host_fw_setup.sh; echo '--- web viewers ---'; bash integration/view.sh; echo; echo 'LAB IS UP. Use option 2 to open the web apps.'");
                    OpenApps();
                    break;
                case "2": OpenApps(); break;
                case "3": Run("bash integration/demo.sh"); break;
                case "4": Run("bash integration/attacks_demo.sh"); break;
                case "5": Run("echo 'Running all 11 attacks (~5-6 min)...'; bash integration/run_all.sh; echo; echo '--- results.csv ---'; cat integration/results/latest.csv"); break;
                case "6":
                    Console.Write("   Which attack? (01..11):  ");
                    string n = (Console.ReadLine() ?? "").Trim();
                    if (n.Length == 1) n = "0" + n;
                    if (n.Length == 2) Run("COMPOSE=docker-compose bash attacks/scenarios/" + n + "/attack.sh");
                    break;
                case "7": Run("docker-compose -f infra/compose.dev.yaml up -d --build; bash infra/gate_a.sh"); break;
                case "8": Run("bash jumphost/gate_b.sh"); break;
                case "9": Run("bash integration/view.sh stop; echo 'viewers stopped.'"); break;
                case "10": Run("docker-compose -f compose.yaml down; bash integration/view.sh stop 2>/dev/null; echo 'lab stopped.'"); break;
                case "0": return;
            }
        }
    }

    static void Cls(){ try{ Console.Clear(); }catch{} }

    static void Run(string cmd)
    {
        Cls();
        var psi = new ProcessStartInfo(bash,
            "-lc \"cd '" + brepo + "' && export MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*' && " + cmd + "\"");
        psi.UseShellExecute = false;
        try { var p = Process.Start(psi); p.WaitForExit(); }
        catch (Exception e) { Console.WriteLine("Error: " + e.Message); }
        Console.WriteLine();
        Console.WriteLine("------------------------------------------------------------");
        Console.Write("Press Enter to return to the menu...");
        Console.ReadLine();
    }

    static void OpenApps()
    {
        string[] urls = {
            "http://127.0.0.1:1880/tank",
            "http://127.0.0.1:8088/",
            "http://127.0.0.1:8081/guacamole/",
            "http://127.0.0.1:5601/"
        };
        foreach (var u in urls)
        {
            try { Process.Start(new ProcessStartInfo(u) { UseShellExecute = true }); }
            catch { }
        }
        Console.WriteLine();
        Console.WriteLine("Opened in your browser: HMI, PLC, Guacamole, Kibana.");
        Console.WriteLine("(If a tab fails, run option 1 first, wait ~1 min, then option 2.)");
        Console.Write("Press Enter...");
        Console.ReadLine();
    }
}
