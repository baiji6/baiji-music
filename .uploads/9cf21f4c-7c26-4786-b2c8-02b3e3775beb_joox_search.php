<?php
/**
 * JOOX 搜索接口 - PHP 图形化工具
 * 逆向自 bai music_4.5.apk -> us.yibai.baimusic.api.JooxApi.search
 *
 * 端点:  POST http://avatar.api.joox.com/commonCgi/search/get
 * 返回:  song_aggregation_list[].item_list[].song_info
 *          - songid   数字歌曲 id
 *          - songmid  字符串歌曲 mid
 *          - songname / singername / albumname (base64 编码, 需解码)
 *          - album_url 封面地址
 *
 * 本页: 自带图形化界面 (HTML 表单), 同时支持 GET 与 POST 两种提交方式。
 * 运行: php -S 0.0.0.0:8080 joox_search.php  然后浏览器打开 http://localhost:8080/
 */

const JOOX_SEARCH_URL = 'http://avatar.api.joox.com/commonCgi/search/get';
const JOOX_SEARCH_HEADERS = [
    'User-Agent: okhttp/5.3.2',
    'Content-Type: application/json',
    'Cookie: _uniqId=e87oit',
];

function joox_search_header() {
    return [
        'iUid' => '0', 'iSid' => '0', 'iCv' => '671220592', 'sPhoneType' => 'Android-V2106A',
        'sOpenUdid' => '0000000046934d5a00000195c34e12e2', 'iMcc' => '65535', 'iMnc' => '65535',
        'sCountry' => 'CN', 'sLang' => 'zh_CN', 'iWmid' => '339585933', 'iChid' => '000',
        'sBackendCountry' => 'hk', 'iUserType' => '2', 'sOsVer' => '30',
        'sSkey' => '9a802401f73705e0d7a6659382eb79de', 'iNetType' => '1', 'iMlid' => '0',
        'iVip' => '0', 'iVvip' => '0', 'iAppStoreChannel' => '0', 'iTerminalType' => '0',
        'sAppid' => '1000716', 'sDebugInfo' => '',
    ];
}

/** base64 解码 (接口返回歌名/歌手/专辑为 base64 编码, 直接得到 UTF-8 字符串) */
function joox_b64d($s) {
    if ($s === '' || $s === null) return '';
    $d = base64_decode($s, true);
    if ($d === false) return $s;
    return $d;
}

/** POST 请求 (curl 优先, 失败回退 file_get_contents) */
function joox_http_post($url, $json) {
    if (function_exists('curl_init')) {
        $ch = curl_init($url);
        curl_setopt_array($ch, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_POST => true,
            CURLOPT_HTTPHEADER => JOOX_SEARCH_HEADERS,
            CURLOPT_POSTFIELDS => $json,
            CURLOPT_ENCODING => 'gzip',
            CURLOPT_TIMEOUT => 15,
            CURLOPT_FOLLOWLOCATION => true,
        ]);
        $body = curl_exec($ch);
        curl_close($ch);
        if ($body !== false) return $body;
    }
    $ctx = stream_context_create(['http' => [
        'method' => 'POST',
        'header' => implode("\r\n", JOOX_SEARCH_HEADERS) . "\r\n",
        'content' => $json,
        'timeout' => 15,
    ]]);
    return @file_get_contents($url, false, $ctx);
}

function joox_search($keyword, $limit = 10) {
    $body = json_encode([
        'header' => joox_search_header(),
        'type' => 0,
        'keyword' => $keyword,
        'keyword_source' => 0,
        'search_id' => strval((int)(microtime(true) * 1000)),
        'nqc_flag' => 0,
        'page_size' => 30,
        'num_per_page' => 30,
        'page' => 0,
        'custom_params' => ['ambi_data' => ''],
    ], JSON_UNESCAPED_UNICODE);

    $raw = joox_http_post(JOOX_SEARCH_URL, $body);
    if ($raw === false || $raw === null) return null;
    $j = json_decode($raw, true);
    if (!$j) return null;

    $rows = [];
    foreach (($j['song_aggregation_list'] ?? []) as $agg) {
        foreach (($agg['item_list'] ?? []) as $item) {
            $si = $item['song_info'] ?? [];
            $mid = $si['songmid'] ?? '';
            if ($mid === '') continue;
            $cover = $si['album_url'] ?? '';
            if (str_starts_with($cover, '//')) $cover = 'https:' . $cover;
            $rows[] = [
                'id' => $si['songid'] ?? '',
                'mid' => $mid,
                'name' => joox_b64d($si['songname'] ?? ''),
                'singer' => joox_b64d($si['singername'] ?? ''),
                'album' => joox_b64d($si['albumname'] ?? ''),
                'cover' => $cover,
                'playtime' => $si['playtime'] ?? 0,
            ];
            if (count($rows) >= $limit) return $rows;
        }
    }
    return $rows;
}

/** 支持 GET 与 POST 两种方式读取输入 ($_REQUEST 同时覆盖两者) */
$method  = $_SERVER['REQUEST_METHOD'] ?? 'GET';
$keyword = trim((string)($_REQUEST['keyword'] ?? ''));
$limit   = (int)($_REQUEST['limit'] ?? 10);
$limit   = $limit > 0 ? $limit : 10;
$results = null;
$error   = '';
if ($keyword !== '') {
    try {
        $results = joox_search($keyword, $limit);
        if ($results === null) {
            $error = '请求失败或返回为空 (检查关键词与网络)';
        } elseif (empty($results)) {
            $error = '未搜到结果';
        }
    } catch (Exception $e) {
        $error = $e->getMessage();
    }
}
?>
<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>JOOX 搜索工具 (获取 id / mid)</title>
<style>
  :root { --bg:#0f1220; --card:#1a1f35; --acc:#1db954; --txt:#e8ecf5; --mut:#8b93a7; }
  * { box-sizing: border-box; }
  body { margin:0; font-family: -apple-system,"Segoe UI",Roboto,"PingFang SC","Microsoft YaHei",sans-serif;
         background:var(--bg); color:var(--txt); padding:24px; }
  h1 { font-size:20px; margin:0 0 4px; }
  .sub { color:var(--mut); font-size:13px; margin-bottom:20px; }
  .card { background:var(--card); border-radius:14px; padding:18px 20px; margin-bottom:18px;
          box-shadow:0 6px 24px rgba(0,0,0,.25); }
  label { display:block; font-size:13px; color:var(--mut); margin:10px 0 6px; }
  input[type=text], select { width:100%; padding:10px 12px; border-radius:10px; border:1px solid #2c3350;
          background:#0e1224; color:var(--txt); font-size:14px; }
  .row { display:flex; gap:12px; flex-wrap:wrap; }
  .row > div { flex:1; min-width:160px; }
  button { margin-top:16px; background:var(--acc); color:#04130a; border:0; border-radius:10px;
           padding:11px 20px; font-size:14px; font-weight:700; cursor:pointer; }
  button:hover { filter:brightness(1.08); }
  .method { display:flex; gap:14px; align-items:center; font-size:13px; color:var(--mut); margin-top:6px; }
  .tag { display:inline-block; background:#243; color:#9fe; font-size:11px; padding:2px 8px; border-radius:6px; margin-left:8px; }
  .err { color:#ff8080; }
  table { width:100%; border-collapse:collapse; font-size:13px; }
  th, td { text-align:left; padding:10px 8px; border-bottom:1px solid #2c3350; vertical-align:middle; }
  th { color:var(--mut); font-weight:600; font-size:12px; }
  .mono { font-family:ui-monospace,Menlo,Consolas,monospace; color:#9fe; }
  img.thumb { width:48px; height:48px; border-radius:8px; object-fit:cover; }
  a { color:var(--acc); text-decoration:none; }
</style>
</head>
<body>
  <h1>JOOX 搜索工具 · 获取 id / mid <span class="tag">bai music 4.5</span></h1>
  <div class="sub">端点: <code>POST avatar.api.joox.com/commonCgi/search/get</code> · 返回 songid(数字) 与 songmid(字符串)</div>

  <form class="card" method="GET" id="frm" action="">
    <label>搜索关键词</label>
    <input type="text" name="keyword" value="<?=htmlspecialchars($keyword)?>" placeholder="例如 周杰伦" required>

    <div class="row">
      <div>
        <label>返回条数</label>
        <select name="limit">
          <?php foreach ([5,10,20,30] as $n): ?>
          <option value="<?=$n?>" <?=$limit===$n?'selected':''?>><?=$n?> 条</option>
          <?php endforeach; ?>
        </select>
      </div>
      <div>
        <label>提交方式 (本工具支持 GET / POST)</label>
        <select name="__method" id="mselect">
          <option value="GET" <?=$method==='GET'?'selected':''?>>GET</option>
          <option value="POST" <?=$method==='POST'?'selected':''?>>POST</option>
        </select>
      </div>
    </div>
    <div class="method">当前请求方式: <b id="cur"><?=htmlspecialchars($method)?></b> ·
      切换上方下拉框会在提交时改变表单 method。</div>
    <button type="submit">搜索</button>
  </form>

  <script>
    document.getElementById('mselect').addEventListener('change', e => {
      document.getElementById('frm').method = e.target.value;
      document.getElementById('cur').textContent = e.target.value;
    });
  </script>

<?php if ($error !== ''): ?>
  <div class="card err">错误: <?=htmlspecialchars($error)?></div>
<?php endif; ?>

<?php if ($results !== null && !empty($results)): ?>
  <div class="card">
    <table>
      <thead>
        <tr><th>#</th><th>封面</th><th>歌名</th><th>歌手</th><th>专辑</th><th>id (songid)</th><th>mid (songmid)</th></tr>
      </thead>
      <tbody>
      <?php foreach ($results as $i => $r): ?>
        <tr>
          <td><?=$i+1?></td>
          <td><?php if (!empty($r['cover'])): ?><img class="thumb" src="<?=htmlspecialchars($r['cover'])?>" alt="cover"><?php endif; ?></td>
          <td><?=htmlspecialchars($r['name'])?></td>
          <td><?=htmlspecialchars($r['singer'])?></td>
          <td><?=htmlspecialchars($r['album'])?></td>
          <td class="mono"><?=htmlspecialchars($r['id'])?></td>
          <td class="mono"><?=htmlspecialchars($r['mid'])?></td>
        </tr>
      <?php endforeach; ?>
      </tbody>
    </table>
  </div>
<?php endif; ?>
</body>
</html>
