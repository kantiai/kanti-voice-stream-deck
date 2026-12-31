# The real Stream Deck app, without a deck: does it accept the plugin, start it and hear it register?
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
function Shot($name) { $b = [Windows.Forms.Screen]::PrimaryScreen.Bounds; $i = New-Object Drawing.Bitmap $b.Width, $b.Height
  [Drawing.Graphics]::FromImage($i).CopyFromScreen(0, 0, 0, 0, $i.Size); $i.Save("$pwd\out\$name.png") }
winget install --id Elgato.StreamDeck --exact --silent --accept-package-agreements --accept-source-agreements --disable-interactivity | Select-Object -Last 4
$exe = "$env:ProgramFiles\Elgato\StreamDeck\StreamDeck.exe"
if (-not (Test-Path $exe)) { throw 'the Stream Deck app was not installed' }
$to = "$env:APPDATA\Elgato\StreamDeck\Plugins"; New-Item -Force -ItemType Directory $to | Out-Null
Copy-Item -Recurse com.kantiai.kanti-tts.sdPlugin $to
Start-Process $exe; Start-Sleep 45; Shot 'app'
Get-CimInstance Win32_Process | Where-Object CommandLine -match 'kanti' | Select-Object Name, CommandLine | Format-List
Get-ChildItem "$env:APPDATA\Elgato\StreamDeck\logs" -Recurse -Filter *.log | ForEach-Object { Copy-Item $_ out; Select-String -Path $_ -Pattern 'kanti|error' | Select-Object -Last 15 }
$bad = Select-String -Path out\*.log -Pattern 'kanti-tts\] Plugin disconnected'
if ($bad) { throw "the app lost the plugin $($bad.Count) times" }
if (-not (Select-String -Path out\*.log -Pattern 'kanti-tts\] Plugin connected')) { throw 'the app did not hear the plugin' }
'The real Stream Deck app: PASS'
