param([switch]$NoBrowser)

$ErrorActionPreference = "Stop"
$root = [System.IO.Path]::GetFullPath($PSScriptRoot).TrimEnd([char]'\') + '\'
$port = 4173
$prefix = "http://127.0.0.1:$port/"
$listener = New-Object System.Net.HttpListener
$listener.Prefixes.Add($prefix)

try {
  $listener.Start()
} catch {
  Write-Host "Não foi possível iniciar o servidor local: $($_.Exception.Message)" -ForegroundColor Red
  Read-Host "Pressione Enter para fechar"
  exit 1
}

$mimeTypes = @{
  ".css" = "text/css; charset=utf-8"
  ".html" = "text/html; charset=utf-8"
  ".ico" = "image/x-icon"
  ".js" = "text/javascript; charset=utf-8"
  ".json" = "application/json; charset=utf-8"
  ".png" = "image/png"
  ".svg" = "image/svg+xml"
  ".webp" = "image/webp"
}

$url = "${prefix}?localPreview=1"
Write-Host "Prévia local: $url" -ForegroundColor Green
Write-Host "Mantenha esta janela aberta. Pressione Ctrl+C para encerrar." -ForegroundColor Yellow
if (-not $NoBrowser) { Start-Process $url }

try {
  while ($listener.IsListening) {
    $context = $listener.GetContext()
    $response = $context.Response
    try {
      if (@("GET", "HEAD") -notcontains $context.Request.HttpMethod) {
        $response.StatusCode = 405
        $response.Close()
        continue
      }

      $relativePath = [System.Uri]::UnescapeDataString($context.Request.Url.AbsolutePath.TrimStart('/'))
      if ([string]::IsNullOrWhiteSpace($relativePath)) { $relativePath = "index.html" }
      $relativePath = $relativePath.Replace('/', [System.IO.Path]::DirectorySeparatorChar)
      $filePath = [System.IO.Path]::GetFullPath((Join-Path $root $relativePath))
      if (-not $filePath.StartsWith($root, [System.StringComparison]::OrdinalIgnoreCase)) {
        $response.StatusCode = 403
        $response.Close()
        continue
      }
      if (-not [System.IO.File]::Exists($filePath)) {
        $response.StatusCode = 404
        $response.Close()
        continue
      }

      $bytes = [System.IO.File]::ReadAllBytes($filePath)
      $extension = [System.IO.Path]::GetExtension($filePath).ToLowerInvariant()
      $response.StatusCode = 200
      $response.ContentType = if ($mimeTypes.ContainsKey($extension)) { $mimeTypes[$extension] } else { "application/octet-stream" }
      $response.ContentLength64 = $bytes.Length
      $response.Headers["Cache-Control"] = "no-store"
      if ($context.Request.HttpMethod -eq "GET") { $response.OutputStream.Write($bytes, 0, $bytes.Length) }
      $response.Close()
    } catch {
      Write-Host "Falha ao atender uma solicitação: $($_.Exception.Message)" -ForegroundColor Red
      try { $response.StatusCode = 500; $response.Close() } catch {}
    }
  }
} finally {
  if ($listener.IsListening) { $listener.Stop() }
  $listener.Close()
}
