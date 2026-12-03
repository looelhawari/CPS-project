using System;
using System.Diagnostics;
using System.IO;

// One-button launcher: double-click and it runs the ENTIRE demo by itself.
//   1) starts the lab (15 containers) + host firewall rule + web viewers
//   2) opens the 4 web apps in the browser
//   3) runs all 11 attacks and prints the scorecard
// No menu, no choices. Just watch.
class Launcher
{
    static string repo, brepo, bash;

    static void Main()
    {
        Console.Title = "OT Zero-Trust Gateway - Running everything";
        try { Console.ForegroundColor = ConsoleColor.Cyan; } catch { }

        // Locate the project folder: prefer the exe's own folder, else D:\CPS.
        repo = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
        if (!File.Exists(Path.Combine(repo, "compose.yaml")))
            if (File.Exists(@"D:\CPS\compose.yaml")) repo = @"D:\CPS";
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
            Console.WriteLine("ERROR: Git Bash not found. Install 'Git for Windows' and run this again.");
            Console.Write("Press Enter to close..."); Console.ReadLine(); return;
        }

        Console.WriteLine("============================================================");
        Console.WriteLine("   OT ZERO-TRUST GATEWAY  -  running the full demo");
        Console.WriteLine("   Arab Academy (AAST) - Cyber-Physical Security project");
        Console.WriteLine("============================================================");
        Console.WriteLine("   Project folder: " + repo);
        Console.WriteLine("   Sit back - this does EVERYTHING automatically (~7-9 min).");
        Console.WriteLine("============================================================");
        Console.WriteLine();

        // STEP 1 - bring the whole lab up, firewall rule, web viewers.
        Run("echo '[1/3] Starting the lab - 15 containers (1-2 min the first time)...'; " +
            "docker-compose -f compose.yaml up -d; " +
            "echo; echo '[*] Applying the host firewall rule...'; bash scripts/host_fw_setup.sh; " +
            "echo '[*] Starting the web viewers...'; bash integration/view.sh; " +
            "echo; echo '[*] Lab is up. Opening the 4 web apps...'");

        // STEP 2 - open the 6 web apps so they are on screen during the attacks.
        OpenApps();

        // STEP 3 - run all 11 attacks and print the scorecard.
        Run("echo '[2/3] Running all 11 attacks + detection (~5-6 min). Watch the web apps - the process stays alive...'; " +
            "bash integration/run_all.sh; " +
            "echo; echo '[3/3] ============== SCORECARD =============='; " +
            "(column -s, -t integration/results/latest.csv 2>/dev/null || cat integration/results/latest.csv); " +
            "echo; P=$(awk -F, 'NR>1 && $2==\"yes\"' integration/results/latest.csv | wc -l | tr -d ' '); " +
            "D=$(awk -F, 'NR>1 && $3==\"yes\"' integration/results/latest.csv | wc -l | tr -d ' '); " +
            "echo \"Prevention: $P/11    Detection: $D/11\"; " +
            "echo; echo 'Kibana dashboard: http://127.0.0.1:5601  ->  Dashboards  ->  OT Gateway - Security Monitoring'");

        Console.WriteLine();
        Console.WriteLine("============================================================");
        Console.WriteLine("  ALL DONE. The 6 web apps are open in your browser:");
        Console.WriteLine("    HMI (tank gauge)   http://127.0.0.1:1880/tank");
        Console.WriteLine("    PLC (tank + pump)  http://127.0.0.1:8088/");
        Console.WriteLine("    Firewall console   http://127.0.0.1:8090/");
        Console.WriteLine("    Attack console     http://127.0.0.1:8095/");
        Console.WriteLine("    Guacamole login    http://127.0.0.1:8081/guacamole/");
        Console.WriteLine("    Kibana dashboard   http://127.0.0.1:5601");
        Console.WriteLine("============================================================");
        Console.Write("  Press Enter to close this window (the lab keeps running)...");
        Console.ReadLine();
    }

    static void Run(string cmd)
    {
        var psi = new ProcessStartInfo(bash,
            "-lc \"cd '" + brepo + "' && export MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*' && " + cmd + "\"");
        psi.UseShellExecute = false;
        try { var p = Process.Start(psi); p.WaitForExit(); }
        catch (Exception e) { Console.WriteLine("Error: " + e.Message); }
    }

    static void OpenApps()
    {
        string[] urls = {
            "http://127.0.0.1:1880/tank",
            "http://127.0.0.1:8088/",
            "http://127.0.0.1:8090/",
            "http://127.0.0.1:8095/",
            "http://127.0.0.1:8081/guacamole/",
            "http://127.0.0.1:5601/"
        };
        foreach (var u in urls)
        {
            try { Process.Start(new ProcessStartInfo(u) { UseShellExecute = true }); }
            catch { }
        }
    }
}
