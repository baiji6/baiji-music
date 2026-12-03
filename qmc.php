<?php
/*
* QQ音乐 NEW-HOT
* By: JW.
* 参数说明: id=QQ音乐id(例如：003aAYrm3GE0Ac)
            level(音质标识) v2.6.8 共 26 档（ogg96 起，代号第3位已加密为 M）:
            low ogg96(Mgg) / standard ogg192(Mgg) / exhigh ogg320(Mgg) / ogg640 ogg640(Mgg)
            lossless flac(Mflac) / hires 高解析(Mflac) / nac 全景声(Mnac)
            dolby~dolby9 杜比1-9(Mmp4) / ra1~ra4 360RA1-4(Mmp4)
            zpyz 臻品全景声1.0(Mflac) / zpqj 臻品全景声2.0(Mflac) / zpqj3 臻品全景声3.0(Mgg)
            vinyl 黑胶(Mflac) / jymaster 母带(Mflac) / dts dts:x(Mmp4)
*/
//error_reporting(0);
header('Access-Control-Allow-Origin:*');
header('Content-type:application/json; charset=utf-8');

define("UrlCDN", "https://aqqmusic.tc.qq.com/");
define("KeyFile", dirname(__FILE__) . "/key.txt");

//API Key 鉴权: key.txt 一行一个 key, 空行和 # 开头的行会被忽略
CheckApiKey();

$id = isset($_REQUEST['id']) ? $_REQUEST['id'] : "";
$level = isset($_REQUEST['level']) ? $_REQUEST['level'] : "standard";

exit(json_encode(QQMUSIC::Main($id, $level), 448));

function CheckApiKey()
{
	$keyFile = KeyFile;
	if (!is_file($keyFile) || !is_readable($keyFile)) {
		exit(json_encode(['code' => 500, 'msg' => '鉴权失败: key.txt 不存在或不可读'], 448));
	}

	$apiKey = '';
	if (!empty($_SERVER['HTTP_X_API_KEY'])) {
		$apiKey = trim($_SERVER['HTTP_X_API_KEY']);
	} elseif (!empty($_SERVER['HTTP_AUTHORIZATION']) && stripos($_SERVER['HTTP_AUTHORIZATION'], 'Bearer ') === 0) {
		$apiKey = trim(substr($_SERVER['HTTP_AUTHORIZATION'], 7));
	} elseif (isset($_GET['key'])) {
		$apiKey = trim($_GET['key']);
	}

	if ($apiKey === '') {
		exit(json_encode(['code' => 401, 'msg' => '缺少 API Key'], 448));
	}

	$keys = file($keyFile, FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES);
	foreach ($keys as $line) {
		$line = trim($line);
		if ($line === '' || $line[0] === '#') {
			continue;
		}
		if (hash_equals($line, $apiKey)) {
			return;
		}
	}

	exit(json_encode(['code' => 403, 'msg' => 'API Key 无效'], 448));
}

class QQMUSIC
{

	public static function Main($mid, $level)
	{
		$musicInfo = self::GetSongInfo($mid);
		if (empty($musicInfo)) {
			return [
				'code' => 401,
				'msg' => '解析失败，该歌曲无该音质'
			];
		}
		$musicLevelAndSize = self::GetSongRealLevelAndSize($musicInfo, $level);
		$musicfilesize = $musicLevelAndSize[1];

		if ($musicfilesize == 0) {
		    $Array = [
				'code' => 401,
				'msg' => '解析失败，该歌曲无该音质'
			];
			return $Array;
		}
		
		$level = $musicLevelAndSize[0];
		
		$interval = max(1, (int)($musicInfo['interval'] ?? 0));
		$musicSize = round($musicfilesize / 1024 / 1024, 2) . "MB";
		$musicinterval = (int)($interval / 60) . "分" . $interval % 60 . "秒";
		$tmp = 1002;
		$musickbps = intval($musicfilesize / $tmp * 8 / $interval) . "kbps";
		$musicQuality = self::GetSongQuality($level);
		
		$music = self::GetSongUrl($mid, self::GetSongFilename($musicInfo, $level));
		$musicUrl = $music['url'];
		$musicEkey = $music['ekey'];
		
		if (!empty($musicInfo['file'])) {
		    $data = [
				'songname' => $musicInfo['name'],
				'singer' => $musicInfo['singer'][0]['name'],
				'album' => $musicInfo['album']['name'],
				'name' => $musicInfo['singer'][0]['name'] . ' - ' . $musicInfo['name'],
				'quality' => $musicQuality,
				'interval' => $musicinterval,
				'size' => $musicSize,
				'kbps' => $musickbps,
				'cover' => 'https://y.qq.com/music/photo_new/T0' . ($musicInfo['mid'] ? '02' : ($musicInfo["vs"][1] ? '62' : '01')) . 'R800x800M000' . ($musicInfo["album"]["mid"] ?: ($musicInfo["vs"][1]?:$musicInfo["singer"][0]["mid"])) . '.jpg',
				'url' => $musicUrl ?: null,
				'ekey' => $musicEkey ?: null
			];
			$Array = [
				'code'=> 200,
				'msg'=> '解析成功',
				'data'=> $data
			];
		} else {
			$Array = [
				'code' => 201,
				'msg' => '解析失败，该歌曲可能无音源'
			];
		}
		return $Array;
	}


	//获取音乐信息
	private static function GetSongInfo($mid)
	{
		$qqmusic_api = 'http://u.y.qq.com/cgi-bin/musicu.fcg';
		$songInfo_data = '{"comm": {"ct": 6,"cv": 200000000,"uin": 0,"guid": 0},"music": {"method": "GetTrackInfo","module": "track_info.UniformRuleCtrlServer","param": {"mids": ["' . $mid . '"],"types": [1]}}}';
		$MusicInfoData = json_decode(self::MloocCurlPost($songInfo_data, $qqmusic_api, 'https://y.qq.com/'), true);
		return $MusicInfoData['music']['data']['tracks'][0] ?? null;
	}

	//根据音质计算出filename
	private static function GetSongFilename($MusicInfo, $level = "standard")
	{
		$vs = $MusicInfo['vs'] ?? [];
		$type = $MusicInfo['type'] ?? '';
		$media_mid = $MusicInfo['file']['media_mid'] ?? '';
		$file = "";
		// 文件前缀第 3 位加密为 M：O400→O4M0 / F000→F0M0 / RS01→RSM1 / TL01→TLM1 /
		// D001→D0M1 / RA01→RAM1 / Q000→Q0M0 / V000→V0M0 / AI00→AIM0 / DT03→DTM3
		switch ($level) {
			case "low":       $file .= "O4M0"; break; // ogg 96
			case "standard":  $file .= "O6M0"; break; // ogg 192
			case "exhigh":    $file .= "O8M0"; break; // ogg 320
			case "ogg640":    $file .= "O8M1"; break; // ogg 640
			case "lossless":  $file .= "F0M0"; break; // flac
			case "hires":     $file .= "RSM1"; break; // hires
			case "nac":       $file .= "TLM1"; break; // nac
			case "dolby":     $file .= "D0M1"; break; // dolby-1
			case "dolby2":    $file .= "D0M2"; break;
			case "dolby3":    $file .= "D0M3"; break;
			case "dolby4":    $file .= "D0M4"; break;
			case "dolby5":    $file .= "D0M5"; break;
			case "dolby6":    $file .= "D0M6"; break;
			case "dolby7":    $file .= "D0M7"; break;
			case "dolby8":    $file .= "D0M8"; break;
			case "dolby9":    $file .= "D0M9"; break;
			case "ra1":       $file .= "RAM1"; break; // 360RA-1
			case "ra2":       $file .= "RAM2"; break;
			case "ra3":       $file .= "RAM3"; break;
			case "ra4":       $file .= "RAM4"; break;
			case "zpyz":      $file .= "Q0M0"; break; // 臻品全景声 1.0
			case "zpqj":      $file .= "Q0M1"; break; // 臻品全景声 2.0
			case "zpqj3":     $file .= "Q0M3"; break; // 臻品全景声 3.0
			case "vinyl":     $file .= "V0M0"; break; // 黑胶
			case "jymaster":  $file .= "AIM0"; break; // 母带
			case "dts":       $file .= "DTM3"; break; // dts:x
			default:          $file .= "O6M0";
				break;
		}
		switch ($level) {
			case "jymaster":
				$file .= $vs[3] ?? '';
				break;
			case "zpyz":
			case "zpqj":
			case "zpqj3":
				$file .= $vs[4] ?? '';
				break;
			default:
				$file .= $media_mid;
				break;
		}
		// 后缀加密：ogg→mgg / flac→mflac / mp4→mmp4 / nac→mnac
		switch ($level) {
			case "low":
			case "standard":
			case "exhigh":
			case "ogg640":
			case "zpqj3": // Q003 原始封装为 ogg
				$file .= ".mgg";
				break;
			case "dolby":
			case "dolby2":
			case "dolby3":
			case "dolby4":
			case "dolby5":
			case "dolby6":
			case "dolby7":
			case "dolby8":
			case "dolby9":
			case "ra1":
			case "ra2":
			case "ra3":
			case "ra4":
			case "dts":
				$file .= ".mmp4";
				break;
			case "nac":
				$file .= ".mnac";
				break;
			case "lossless":
			case "hires":
			case "zpyz":
			case "zpqj":
			case "vinyl":
			case "jymaster":
				$file .= ".mflac";
				break;
			default:
				$file .= ".mgg";
				break;
		}
		return $file;
	}
	
	private static function GetSongRealLevelAndSize($musicInfo, $level = "standard") {
	    $lowerLevels = [
	        "dts" => "jymaster",
	        "jymaster" => "vinyl",
	        "vinyl" => "zpqj3",
	        "zpqj3" => "zpqj",
	        "zpqj" => "zpyz",
	        "zpyz" => "hires",
	        "ra4" => "ra3",
	        "ra3" => "ra2",
	        "ra2" => "ra1",
	        "ra1" => "zpyz",
	        "dolby9" => "dolby8",
	        "dolby8" => "dolby7",
	        "dolby7" => "dolby6",
	        "dolby6" => "dolby5",
	        "dolby5" => "dolby4",
	        "dolby4" => "dolby3",
	        "dolby3" => "dolby2",
	        "dolby2" => "dolby",
	        "dolby" => "zpyz",
	        "hires" => "lossless",
	        "nac" => "hires",
	        "lossless" => "exhigh",
	        "exhigh" => "ogg640",
	        "ogg640" => "standard",
	        "standard" => "low"
	    ];
	    $currentSize = self::GetSongSize($musicInfo, $level);
	    if ($level !== "low" && $currentSize === 0) {
	        return self::GetSongRealLevelAndSize($musicInfo, isset($lowerLevels[$level]) ? $lowerLevels[$level] : "standard");
	    }
	    return [$level, $currentSize];
	}
	
	//获取音乐大小
	private static function GetSongSize($musicInfo, $level = "standard")
	{
		$data = $musicInfo['file'] ?? [];
		$newSize = $data["size_new"] ?? [];
		$songSize = 0;
		
		// 360RA 大小是数组，取首个非零；其余新档位按对应 size 字段 / size_new 槽位
		$ra = isset($data['size_360ra']) && is_array($data['size_360ra'])
			? $data['size_360ra'] : [];
		$raSize = 0;
		foreach ($ra as $v) { if ($v > 0) { $raSize = $v; break; } }

		switch ($level) {
			case "low":
				$songSize = $data['size_96ogg'] ?? 0;
				break;
			case "standard":
				$songSize = $data['size_128mp3'] ?? 0;
				break;
			case "exhigh":
				$songSize = $data['size_320mp3'] ?? 0;
				break;
			case "ogg640": // 无独立字段，复用 320 档大小占位（仅用于降级判定）
				$songSize = $data['size_320mp3'] ?? 0;
				break;
			case "lossless":
				$songSize = $data['size_flac'] ?? 0;
				break;
			case "hires":
			case "nac":
				$songSize = $data['size_hires'] ?? 0;
				break;
			case "dolby":
			case "dolby2":
			case "dolby3":
			case "dolby4":
			case "dolby5":
			case "dolby6":
			case "dolby7":
			case "dolby8":
			case "dolby9":
				$songSize = $data['size_dolby'] ?? 0;
				break;
			case "ra1":
			case "ra2":
			case "ra3":
			case "ra4":
				// 上游 size_360ra 常为空数组，但该档实际可取流（如《雨爱》）。
				// 用 size_new 最大值作占位，避免被 size==0 的降级逻辑误伤。
				$songSize = $raSize > 0 ? $raSize : (!empty($newSize) ? max($newSize) : 0);
				break;
			case "dts":
				$songSize = $data['size_dts'] ?? 0;
				break;
			case "zpyz":
				$songSize = !isset($newSize[1]) ? 0 : $newSize[1];
				break;
			case "zpqj":
				$songSize = !isset($newSize[2]) ? 0 : $newSize[2];
				break;
			case "zpqj3":
				$songSize = !isset($newSize[3]) ? 0 : $newSize[3];
				break;
			case "vinyl":
				$songSize = !isset($newSize[0]) ? 0 : $newSize[0];
				break;
			case "jymaster":
				$songSize = !isset($newSize[0]) ? 0 : $newSize[0];
				break;
		}
		
		return $songSize;
	}

	//根据音乐大小判断音质类型
	private static function GetSongQuality($level)
	{
	    $qualityName = "";
		switch ($level) {
			case "low":
				$qualityName = "ogg 96";
				break;
			case "standard":
				$qualityName = "ogg 192";
				break;
			case "exhigh":
				$qualityName = "ogg 320";
				break;
			case "ogg640":
				$qualityName = "ogg 640";
				break;
			case "lossless":
				$qualityName = "flac";
				break;
			case "hires":
				$qualityName = "hires";
				break;
			case "nac":
				$qualityName = "nac";
				break;
			case "dolby":
				$qualityName = "dolby-1";
				break;
			case "dolby2": $qualityName = "dolby-2"; break;
			case "dolby3": $qualityName = "dolby-3"; break;
			case "dolby4": $qualityName = "dolby-4"; break;
			case "dolby5": $qualityName = "dolby-5"; break;
			case "dolby6": $qualityName = "dolby-6"; break;
			case "dolby7": $qualityName = "dolby-7"; break;
			case "dolby8": $qualityName = "dolby-8"; break;
			case "dolby9": $qualityName = "dolby-9"; break;
			case "ra1":    $qualityName = "360RA-1"; break;
			case "ra2":    $qualityName = "360RA-2"; break;
			case "ra3":    $qualityName = "360RA-3"; break;
			case "ra4":    $qualityName = "360RA-4"; break;
			case "zpyz":
				$qualityName = "臻品全景声 1.0";
				break;
			case "zpqj":
				$qualityName = "臻品全景声 2.0";
				break;
			case "zpqj3":
				$qualityName = "臻品全景声 3.0";
				break;
			case "vinyl":
				$qualityName = "黑胶";
				break;
			case "jymaster":
				$qualityName = "母带";
				break;
			case "dts":
				$qualityName = "dts:x";
				break;
			default:
				$qualityName = "ogg 192";
				break;
		}
		return $qualityName;
	}

	//获取音乐链接
	private static function GetSongUrl($mid, $filename)
	{
	    $pmidCacheFile = dirname(__FILE__) . '/_pmid.json';
        $pmidJson = is_file($pmidCacheFile) ? json_decode(file_get_contents($pmidCacheFile), true) : null;
	    $pmid = $pmidJson["mid"] ?? '';
	    
		$post_data = '{"comm": {"ct": 6,"cv": 200000000,"uin": 0,"guid": ""},"music": {"method": "CgiGetHotVkey","module": "music.vkey.GetEVkey","param": {"filename": ["' . $filename . '"],"songmid": ["' . $pmid . '"]}},"ekey":{"method":"GetEkey","module": "music.vkey.GetEVkey","param":{"finfo":[{"filename":"' . $filename . '","mid":"' . $mid . '"}]}}}';

		// 调试：把原始请求体写入文件
		file_put_contents(dirname(__FILE__) . '/_post_data_debug.txt', $post_data . PHP_EOL, FILE_APPEND);

		$MusicData = json_decode(self::MloocCurlPost($post_data, "http://u.y.qq.com/cgi-bin/musicu.fcg", 'https://y.qq.com/'), true);
		
		//开始拼接音乐地址
		$urls = $MusicData['music']['data']['urls'] ?? [];
		$purl = $urls[0]['purl'] ?? '';
		if (!empty($purl)) $purl = UrlCDN . $purl . '&redirect=1';
		$ekeyInfo = $MusicData['ekey']['data']['ekeyinfo'] ?? [];
		$ekey = $ekeyInfo[0]['ekey'] ?? '';
		
		return [
		    "url" => $purl,
		    "ekey" => $ekey
		];
	}
	
	//封装的Post方法
	public static function MloocCurlPost($post_data = '', $url = '', $ifurl = '', $UserAgent = '')
	{
		$curl = curl_init();
		curl_setopt($curl, CURLOPT_URL, $url);
		curl_setopt($curl, CURLOPT_USERAGENT, $UserAgent);
		if ($ifurl != '') {
			curl_setopt($curl, CURLOPT_REFERER, $ifurl);
		}
		#关闭SSL
		curl_setopt($curl, CURLOPT_SSL_VERIFYPEER, false);
		curl_setopt($curl, CURLOPT_SSL_VERIFYHOST, false);
		#返回数据不直接显示
		curl_setopt($curl, CURLOPT_RETURNTRANSFER, 1);
		curl_setopt($curl, CURLOPT_POST, 1);
		curl_setopt($curl, CURLOPT_POSTFIELDS, $post_data);
		$response = curl_exec($curl);
		curl_close($curl);
		return $response;
	}
}
