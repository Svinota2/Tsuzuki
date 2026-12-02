param(
    [Parameter(Mandatory, ParameterSetName='check')][switch]$Check,
    [Parameter(Mandatory, ParameterSetName='post')][ValidateNotNullOrEmpty()][string]$Text,
    [Parameter(Mandatory, ParameterSetName='release')][ValidatePattern('^v?[0-9]+(?:\.[0-9]+){1,3}$')][string]$Tag
)
$ErrorActionPreference = 'Stop'
$channel = '@TsuzukiAnime'
$folder = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'TsuzukiPublisher'
$secure = (Get-Content -LiteralPath (Join-Path $folder 'telegram.dpapi') -Raw).Trim() | ConvertTo-SecureString
$token = [Net.NetworkCredential]::new('', $secure).Password
function CallTelegram($method, $payload) {
    try {
        $result = Invoke-RestMethod -Method Post -Uri ("https://api.telegram.org/bot" + $token + "/" + $method) -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes(($payload | ConvertTo-Json -Compress))) -TimeoutSec 25
        if (!$result.ok) { throw 'Telegram rejected request' }
        return $result.result
    } catch { throw "Метод Telegram $method недоступен. Проверь сеть, токен и права бота." }
}
$bot = CallTelegram 'getMe' @{}
$member = CallTelegram 'getChatMember' @{chat_id=$channel; user_id=$bot.id}
if ($member.status -ne 'administrator' -or !$member.can_post_messages) { throw "Боту @$($bot.username) нужно право публикации в $channel." }
if ($Check) { Write-Output "Бот @$($bot.username) может публиковать в $channel."; return }
if ($Tag) {
    $release = Invoke-RestMethod -Uri ("https://api.github.com/repositories/1449356634/releases/tags/" + $Tag) -Headers @{'User-Agent'='Tsuzuki-release-publisher'} -TimeoutSec 30
    if ($release.draft) { throw 'Релиз ещё не опубликован.' }
    $Text = ("Вышла Tsuzuki " + $release.tag_name + [Environment]::NewLine + [Environment]::NewLine + $release.body + [Environment]::NewLine + [Environment]::NewLine + "Скачать: " + $release.html_url).Trim()
}
if ([string]::IsNullOrWhiteSpace($Text) -or $Text.Length -gt 4096) { throw 'Длина публикации должна составлять от 1 до 4096 символов.' }
$sent = CallTelegram 'sendMessage' @{chat_id=$channel; text=$Text}
Write-Output ("https://t.me/TsuzukiAnime/" + $sent.message_id)
