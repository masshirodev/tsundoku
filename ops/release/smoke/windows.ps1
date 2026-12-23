# tsundoku's release smoke test on Windows (doc/RELEASE.md, "Smoke test"),
# run over `ssh win-test` by ops/release/smoke.sh with the bundle, the
# library and probe.mjs already copied into the home folder. tsundoku.exe,
# the tray (doc/TRAY.md), is what a friend starts; over SSH there's no
# taskbar, so it runs without an icon, as it must be able to.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$t = "$HOME\tsundoku-smoke"
$b = "$t\tsundoku"
$data = "$env:LOCALAPPDATA\tsundoku"
# A third-party site, chosen because it sits behind Cloudflare's "Just a
# moment..." check: the URL doc/EXTENSION-ENGINE.md ("The solver's browser")
# measured FlareSolverr against on Windows and on Linux. If it ever drops its
# check, the solve says so apart from a failure (below), and this is the
# line to change.
$challenged = 'https://kumaraw.com/'
$failed = 0
function Check($what, $ok, $detail = '') {
	if ($ok) { "ok   $what $detail" } else { "FAIL $what $detail"; $script:failed++ }
}
function Answers {
	try { (Invoke-WebRequest -UseBasicParsing 'http://127.0.0.1:42143/manifest.webmanifest' -TimeoutSec 3).StatusCode -eq 200 } catch { $false }
}
function Mine { @(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -like "$b\*" }) }
function Servers { @(Mine | Where-Object { $_.CommandLine -like '*serve.ts*' }).Count }
# FlareSolverr and the Chromium it starts run from the data folder, not the
# bundle, so Mine never sees them.
function Solvers { @(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -like "$data\flaresolverr\*" }) }
# taskkill /T takes the solver's tree at once, but a Chromium can still be on
# its way out a moment later (seen on the VM), so give it ten seconds.
function SolversGone { for ($i = 0; $i -lt 10 -and (Solvers).Count; $i++) { Start-Sleep 1 }; (Solvers).Count -eq 0 }
function SolverAnswers {
	try { (Invoke-WebRequest -UseBasicParsing 'http://127.0.0.1:8191/' -TimeoutSec 3).StatusCode -eq 200 } catch { $false }
}
# One request.get of the challenged site through FlareSolverr's API, as the
# engine sends it. curl.exe, not curl: in Windows PowerShell 5.1 that is
# Invoke-WebRequest. Its answer, in FlareSolverr 3.4.6's own words
# (src/flaresolverr_service.py, _evil_logic): status "ok" with "Challenge
# solved!" when it cleared the check, "ok" with "Challenge not detected!" when
# the page had none, and status "error" with the reason otherwise, such as
# "Error solving the challenge. Timeout after 60.0 seconds.". Any other
# answer counts as a failure, so a wording that changes fails loudly rather
# than passing as a skip.
# The answer goes to a file and is read back as UTF-8: piped, PowerShell 5.1
# would decode it, the page's HTML included, in the console's code page.
function Solve {
	Remove-Item "$t\solved.json" -ErrorAction SilentlyContinue
	$watch = [Diagnostics.Stopwatch]::StartNew()
	& curl.exe -s -m 90 -o "$t\solved.json" -H 'Content-Type: application/json' --data-binary "@$solveBody" 'http://127.0.0.1:8191/v1'
	$code = $LASTEXITCODE
	$secs = [int]$watch.Elapsed.TotalSeconds
	$raw = ''
	if (Test-Path "$t\solved.json") { $raw = [IO.File]::ReadAllText("$t\solved.json") }
	$answer = $null
	try { $answer = $raw | ConvertFrom-Json } catch { $answer = $null }
	if (-not $answer) {
		$head = $raw.Substring(0, [Math]::Min(120, $raw.Length)) -replace '\s+', ' '
		return [pscustomobject]@{ Outcome = 'failed'; Secs = $secs; Why = "curl exit $code, no JSON answer ($($raw.Length) chars: $head)" }
	}
	$clearance = @($answer.solution.cookies | Where-Object { $_.name -eq 'cf_clearance' }).Count -gt 0
	if ($answer.status -eq 'ok' -and $answer.message -eq 'Challenge solved!' -and $clearance) {
		return [pscustomobject]@{ Outcome = 'solved'; Secs = $secs; Why = 'Challenge solved!, cf_clearance set' }
	}
	if ($answer.status -eq 'ok' -and $answer.message -eq 'Challenge not detected!') {
		return [pscustomobject]@{ Outcome = 'unchallenged'; Secs = $secs; Why = 'Challenge not detected!' }
	}
	$why = "$($answer.status): $($answer.message)"
	if (-not $clearance) { $why = "$why, no cf_clearance cookie" }
	[pscustomobject]@{ Outcome = 'failed'; Secs = $secs; Why = $why }
}

Remove-Item -Recurse -Force $t, $data -ErrorAction SilentlyContinue
Expand-Archive -Path "$HOME\bundle.zip" -DestinationPath $t
New-Item -ItemType Directory -Force "$data\library" | Out-Null
Expand-Archive -Path "$HOME\library.zip" -DestinationPath "$data\library"
# FlareSolverr as the README tells a friend to install it: its zip unzipped
# into the data folder, where it makes a flaresolverr\ folder, the first place
# the launcher looks (solverAt, ops/release/launcher/plan.ts). smoke.sh copies
# it in as flaresolverr.zip, whatever its version. About 330 MB, so no time
# limit around it.
'--- FlareSolverr, unzipped into the data folder'
Check 'flaresolverr.zip was copied in' (Test-Path "$HOME\flaresolverr.zip")
if (Test-Path "$HOME\flaresolverr.zip") { Expand-Archive -Path "$HOME\flaresolverr.zip" -DestinationPath $data }
Check 'and holds flaresolverr\flaresolverr.exe' (Test-Path "$data\flaresolverr\flaresolverr.exe")

'--- start'
Start-Process -FilePath "$b\tsundoku.exe" -ArgumentList '--no-browser'
for ($i = 0; $i -lt 90 -and -not (Answers); $i++) { Start-Sleep 2 }
Check 'tsundoku.exe starts tsundoku' (Answers)
$tray = @(Mine | Where-Object { $_.Name -eq 'tsundoku.exe' })
Check 'one tray runs' ($tray.Count -eq 1)
# Its child, the launcher, is a console program given no window (CREATE_NO_WINDOW).
$launcher = @(Mine | Where-Object { $_.ParentProcessId -eq $tray[0].ProcessId -and $_.CommandLine -like '*launch.ts*--tray*' })
Check 'and runs the launcher in tray mode' ($launcher.Count -eq 1)

'--- probe'
& "$b\node\node.exe" "$HOME\probe.mjs" $b
Check 'the probe passes' ($LASTEXITCODE -eq 0)

'--- fingerprint (the bundle''s own tools)'
& powershell -ExecutionPolicy Bypass -File "$HOME\fingerprint.ps1" -Bundle $b
Check 'the bundle fingerprints a tone' ($LASTEXITCODE -eq 0)

'--- solver (FlareSolverr, started by the launcher, solves a challenged site)'
# It answered GET / about 40 s after its first start on the VM.
$clock = [Diagnostics.Stopwatch]::StartNew()
while ($clock.Elapsed.TotalSeconds -lt 120 -and -not (SolverAnswers)) { Start-Sleep 2 }
$up = SolverAnswers
Check "FlareSolverr answers on 127.0.0.1:8191 ($([int]$clock.Elapsed.TotalSeconds) s waited)" $up
if ($up) {
	# ASCII, so no byte-order mark: Windows PowerShell 5.1's UTF8 writes one,
	# and a JSON body must not start with it.
	$solveBody = "$t\solve.json"
	[IO.File]::WriteAllText($solveBody, "{""cmd"":""request.get"",""url"":""$challenged"",""maxTimeout"":60000}", [Text.Encoding]::ASCII)
	$attempt = Solve
	"     solve 1: $($attempt.Outcome) in $($attempt.Secs) s ($($attempt.Why))"
	if ($attempt.Outcome -eq 'failed') {
		# Once more: the one timeout seen on the VM was the first request after
		# the solver's first start, and the eight after it were solved.
		$attempt = Solve
		"     solve 2: $($attempt.Outcome) in $($attempt.Secs) s ($($attempt.Why))"
	}
	if ($attempt.Outcome -eq 'unchallenged') {
		# Not tsundoku's failure: the site chose to drop its check. Not a pass
		# either, since nothing was solved; $challenged wants a site that has one.
		"skip challenged site not challenged: $challenged answered with no check ($($attempt.Secs) s)"
	} else {
		Check "FlareSolverr clears Cloudflare's check on $challenged" ($attempt.Outcome -eq 'solved') "($($attempt.Secs) s, $($attempt.Why))"
	}
}

'--- listening'
$wide = @(Get-NetTCPConnection -State Listen | Where-Object { $_.LocalPort -in 42143, 4590, 8191 })
$wide | ForEach-Object { "$($_.LocalAddress):$($_.LocalPort) $((Get-Process -Id $_.OwningProcess).Name)" }
Check 'nothing listens beyond loopback' (@($wide | Where-Object { $_.LocalAddress -ne '127.0.0.1' }).Count -eq 0)

'--- a second start'
$second = Start-Process -FilePath "$b\tsundoku.exe" -PassThru -Wait
Check 'returns at once' ($second.ExitCode -eq 0)
Start-Sleep 3
Check "and starts nothing more ($(Servers) server, $(@(Mine | Where-Object { $_.Name -eq 'tsundoku.exe' }).Count) tray)" ((Servers) -eq 1 -and @(Mine | Where-Object { $_.Name -eq 'tsundoku.exe' }).Count -eq 1)
Check 'and tsundoku still answers' (Answers)

'--- quit'
$quit = Start-Process -FilePath "$b\tsundoku.exe" -ArgumentList '--quit' -PassThru -Wait
Check '--quit stops it, and waits until it has' ($quit.ExitCode -eq 0)
Start-Sleep 2
Check "nothing of the bundle left running ($((Mine).Count))" ((Mine).Count -eq 0)
Check 'no java or node left' (@(Get-Process java, node -ErrorAction SilentlyContinue).Count -eq 0)
Check 'nothing of FlareSolverr left running' (SolversGone) "($((Solvers).Count))"
Check 'and the tray took its address with it' (-not (Test-Path "$data\tray.json"))

'--- tsundoku.cmd, in a window as before'
$p = Start-Process -FilePath "$b\tsundoku.cmd" -ArgumentList '--no-browser' -PassThru -WindowStyle Hidden `
	-RedirectStandardOutput "$t\launch.log" -RedirectStandardError "$t\launch.err"
# The launcher prints its address just after the server first answers, so
# wait for the line itself: checking it the moment tsundoku answered raced
# that print (2026.11.01.1's first smoke run failed here, the bundle fine).
$opened = { (Test-Path "$t\launch.log") -and ((Get-Content "$t\launch.log") -match 'Open http') }
for ($i = 0; $i -lt 90 -and -not ((Answers) -and (& $opened)); $i++) { Start-Sleep 2 }
Check 'still starts it' (& $opened)
taskkill /pid $p.Id /T /F | Out-Null
Start-Sleep 3
Check 'and closing its window stops it' (@(Get-Process java, node -ErrorAction SilentlyContinue).Count -eq 0)
Check 'and FlareSolverr with it' (SolversGone) "($((Solvers).Count))"

'--- tray.log'; Get-Content "$data\logs\tray.log" -Tail 20
'--- launcher.log'; Get-Content "$data\logs\launcher.log" -Tail 20
if ($failed) { "`n$failed failed"; exit 1 } else { "`nall passed" }
