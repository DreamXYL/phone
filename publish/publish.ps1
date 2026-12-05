param(
    [string]$Repository = 'DreamXYL/phone',
    [string]$Tag = 'v2.1.0'
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
if (-not $env:GH_TOKEN) { throw 'Set GH_TOKEN for this process; the token is never saved to disk.' }
$headers = @{
    Authorization = 'Bearer ' + $env:GH_TOKEN
    Accept = 'application/vnd.github+json'
    'X-GitHub-Api-Version' = '2022-11-28'
    'User-Agent' = 'phone-cloud-publisher'
}
function Api([string]$method, [string]$route, $body = $null) {
    $params = @{ Uri = 'https://api.github.com' + $route; Method = $method; Headers = $headers; TimeoutSec = 120 }
    if ($null -ne $body) {
        $params.ContentType = 'application/json; charset=utf-8'
        $params.Body = [Text.Encoding]::UTF8.GetBytes(($body | ConvertTo-Json -Depth 15 -Compress))
    }
    Invoke-RestMethod @params
}

$files = @(
    'README.md', 'index.html', 'index.cloud.js', 'loader.js',
    'build-manifest.json', 'runtime.cjs', 'build.cjs', 'package.json', 'VERIFY.md',
    'tests/runtime.test.cjs', 'tests/build.test.cjs',
    'upstream/index.original.js', 'publish/publish.ps1'
)
foreach ($file in $files) {
    $full = Join-Path $root $file
    if (-not (Test-Path -LiteralPath $full -PathType Leaf)) { throw ('Missing file: ' + $file) }
    $text = [IO.File]::ReadAllText($full)
    if ($text -match '(?:ghp_|github_pat_|sk-)[a-zA-Z0-9_\-]{20,}') { throw ('Credential scan failed: ' + $file) }
}
$prefix = '/repos/' + $Repository
$repo = Api 'GET' $prefix
if ($repo.private) { throw 'CDN publishing expects the existing public phone repository; repository visibility was not changed.' }
$branch = $repo.default_branch
$ref = Api 'GET' ($prefix + '/git/ref/heads/' + $branch)
$parent = $ref.object.sha
$commit = Api 'GET' ($prefix + '/git/commits/' + $parent)
$treeEntries = @()
foreach ($file in $files) {
    $blob = Api 'POST' ($prefix + '/git/blobs') @{
        encoding = 'base64'
        content = [Convert]::ToBase64String([IO.File]::ReadAllBytes((Join-Path $root $file)))
    }
    $treeEntries += @{path=$file; mode='100644'; type='blob'; sha=$blob.sha}
    Write-Output ('BLOB_OK ' + $file)
}
$tree = Api 'POST' ($prefix + '/git/trees') @{base_tree=$commit.tree.sha; tree=$treeEntries}
$created = Api 'POST' ($prefix + '/git/commits') @{
    message = 'Release cloud phone v2.1.0: real models and generation via current Tavern backend'
    tree = $tree.sha
    parents = @($parent)
}
# Non-force update: concurrent changes are not overwritten.
$updated = Api 'PATCH' ($prefix + '/git/refs/heads/' + $branch) @{sha=$created.sha; force=$false}
$tagResult = ''
try {
    $tagged = Api 'POST' ($prefix + '/git/refs') @{ref='refs/tags/' + $Tag; sha=$created.sha}
    $tagResult = $tagged.object.sha
} catch {
    $existing = Api 'GET' ($prefix + '/git/ref/tags/' + $Tag)
    if ($existing.object.sha -ne $created.sha) { throw ('Tag already points to another commit: ' + $Tag) }
    $tagResult = $existing.object.sha
}
$pagesResult = $null
try {
    $pagesResult = Api 'GET' ($prefix + '/pages')
} catch {
    if ($_.Exception.Response -and [int]$_.Exception.Response.StatusCode -eq 404) {
        try { $pagesResult = Api 'POST' ($prefix + '/pages') @{source=@{branch=$branch;path='/'}} }
        catch { Write-Output ('PAGES_SETUP_ERROR ' + $_.Exception.Message) }
    } else { Write-Output ('PAGES_QUERY_ERROR ' + $_.Exception.Message) }
}
$result = [ordered]@{
    repository=$Repository; branch=$branch; parent=$parent; commit=$created.sha; tag=$Tag; tagCommit=$tagResult;
    files=$files; pages=if($pagesResult){$pagesResult.html_url}else{$null}; pagesStatus=if($pagesResult){$pagesResult.status}else{$null}
}
$json = $result | ConvertTo-Json -Depth 5
[IO.File]::WriteAllText((Join-Path $PSScriptRoot 'publish-result.json'), $json, [Text.UTF8Encoding]::new($false))
Write-Output $json
