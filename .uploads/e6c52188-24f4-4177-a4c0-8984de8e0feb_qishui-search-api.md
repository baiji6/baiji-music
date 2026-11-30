# 汽水音乐搜索接口完整说明

> 来源：本仓库 v2.6.8 的汽水音乐实现。
> 代码位置：[qishui_api.dart](../lib/network/qishui/qishui_api.dart)、[music_api.dart](../lib/network/music_api.dart)、[models.dart](../lib/models/models.dart)。
> 接口可能随服务端变更失效；仅用于学习 / 研究。

---

## 1. 基本信息

| 项 | 值 |
| --- | --- |
| URL | `https://api-vehicle.volcengine.com/v2/search/type` |
| Method | `GET` |
| 鉴权 | **无**：零签名、零登录、无 Cookie |
| 请求头 | `User-Agent` + `Accept`（见下） |
| 超时 | 连接 10s / 读取 20s |
| 响应格式 | JSON |
| 源码 | [QishuiApi.search](../lib/network/qishui/qishui_api.dart#L149-L173) |

这是火山引擎（Volcengine）侧的匿名聚合搜索接口，参数指定 `search_source=qishui` 后返回汽水音乐内容，不需要汽水客户端签名。

---

## 2. 请求参数

| 参数 | 类型 | 必填 | 值 / 规则 | 说明 |
| --- | --- | --- | --- | --- |
| `keyword` | string | 是 | 搜索关键词 | 原始文本，URL 编码后发送 |
| `search_source` | string | 是 | `qishui` | 固定值 |
| `search_type` | string | 是 | `music` | 固定值 |
| `limit` | int | 是 | `num < 10 ? 10 : num` | 每页数量；实测支持 10 / 20 / 30 / 50 |
| `real_offset` | int | 否 | `(page - 1) * num` | **仅 `page > 1` 时携带**；第 1 页不要传 |

页码从 1 开始。代码里的分页逻辑：

```dart
final query = <String, dynamic>{
  'keyword': keyword,
  'search_source': 'qishui',
  'search_type': 'music',
  'limit': num < 10 ? 10 : num,
};
if (page > 1) {
  query['real_offset'] = (page - 1) * num;
}
```

### 请求头

```http
User-Agent: com.bytedance.byteautoservice/320001 (Linux; U; Android 11; zh_CN)
Accept: application/json
```

---

## 3. 完整请求示例

### 第 1 页（每页 20）

```http
GET https://api-vehicle.volcengine.com/v2/search/type?keyword=%E5%91%A8%E6%9D%B0%E4%BC%A6&search_source=qishui&search_type=music&limit=20
User-Agent: com.bytedance.byteautoservice/320001 (Linux; U; Android 11; zh_CN)
Accept: application/json
```

### 第 2 页（每页 20）

```http
GET https://api-vehicle.volcengine.com/v2/search/type?keyword=%E5%91%A8%E6%9D%B0%E4%BC%A6&search_source=qishui&search_type=music&limit=20&real_offset=20
User-Agent: com.bytedance.byteautoservice/320001 (Linux; U; Android 11; zh_CN)
Accept: application/json
```

### 第 3 页（每页 30）

```http
GET https://api-vehicle.volcengine.com/v2/search/type?keyword=%E5%91%A8%E6%9D%B0%E4%BC%A6&search_source=qishui&search_type=music&limit=30&real_offset=60
User-Agent: com.bytedance.byteautoservice/320001 (Linux; U; Android 11; zh_CN)
Accept: application/json
```

### Python 示例

```python
import requests

resp = requests.get(
    "https://api-vehicle.volcengine.com/v2/search/type",
    params={
        "keyword": "周杰伦",
        "search_source": "qishui",
        "search_type": "music",
        "limit": 20,
    },
    headers={
        "User-Agent": "com.bytedance.byteautoservice/320001 (Linux; U; Android 11; zh_CN)",
        "Accept": "application/json",
    },
    timeout=20,
)
data = resp.json()
for it in data.get("data", {}).get("list", []):
    author = it.get("author_info") or {}
    print(it.get("item_id"), it.get("title"), author.get("name"))
```

---

## 4. 响应结构

真实响应结构（取自离线契约测试 [qishui_api_test.dart](../test/qishui_api_test.dart#L94-L128)）：

```json
{
  "errno": 0,
  "data": {
    "list": [
      {
        "item_id": "7706108005905319974",
        "title": "等你下课（杰伦）",
        "author_info": {"name": "孤独0321"},
        "duration": 220,
        "cover_url": "https://p3-luna.douyinpic.com/img/tos-cn-v-2774c002/abc~tplv.image",
        "media_type": "music"
      },
      {
        "item_id": "6732899843179546625",
        "title": "蜗牛",
        "author_info": {"name": "动力火车"},
        "duration": 308,
        "cover_url": "https://p6-luna.douyinpic.com/img/xyz.image"
      }
    ],
    "search_params": "{\"offset\":10}"
  }
}
```

### 字段说明

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `errno` | int | `0` 表示成功；解析代码未强校验，异常结构统一返回空列表 |
| `data.list[]` | array | 搜索结果 |
| `list[].item_id` | string | 音频文章 ID，**核心 ID**；为空则丢弃该条 |
| `list[].title` | string | 歌名（汽水 UGC 标题） |
| `list[].author_info.name` | string | 作者 / 歌手昵称 |
| `list[].duration` | int | 时长，**秒** |
| `list[].cover_url` | string | 封面直链（`p3-luna.douyinpic.com` / `p6-luna.douyinpic.com`） |
| `list[].media_type` | string | 媒体类型（代码未使用） |
| `data.search_params` | string | 服务端分页信息（JSON 字符串，代码未使用） |

---

## 5. 解析与字段映射

解析函数：[QishuiApi.parseSearchResponse](../lib/network/qishui/qishui_api.dart#L180-L205)。

| 响应字段 | `QishuiSong` | 最终 `Song` |
| --- | --- | --- |
| `item_id` | `itemId` | `mid`（字符串） |
| `item_id` | `itemId` | `songId`（`int.tryParse`，失败为 0） |
| `title` | `name` | `name` |
| `author_info.name` | `singer` | `singer` |
| `duration`（秒） | `durationSeconds` | `duration`（秒 × 1000，毫秒） |
| `cover_url` | `cover` | `cover` |
| — | `album`（默认空） | `album` |
| — | — | `source = 'qishui'` |

转换代码：[MusicApi.qishuiSongToSong](../lib/network/music_api.dart#L193-L203)。

解析规则：

1. `data`、`data.list` 任一不是 Map / List → 返回空列表，不抛异常。
2. `item_id` 为空的条目直接跳过。
3. `author_info` 缺失或不是 Map → `singer` 为空串。
4. `duration` 按整数秒解析，解析失败按 0 处理。
5. `album` 搜索响应不提供，留空。

---

## 6. 接入链路

```
MusicApi.search(Source.qishui)
  → MusicApi.searchQishui(keyword, page, num)
    → QishuiApi.search(keyword, page, num)
      → GET api-vehicle.volcengine.com/v2/search/type
      → parseSearchResponse
      → 写入 QishuiApi._songCache[itemId]
    → qishuiSongToSong
  → List<Song>
```

- 分发入口：[music_api.dart](../lib/network/music_api.dart#L172-L174)
- 汽水分支：[music_api.dart](../lib/network/music_api.dart#L182-L203)
- 结果缓存：`QishuiApi._songCache`（`itemId → QishuiSong`），供后续接口补全。

---

## 7. 边界与注意事项

- **零签名**：不要给搜索请求加 `X-Gorgon` / `X-Khronos` 等字节系签名头，加了反而可能被拒。
- **limit 归一化**：`num < 10` 时代码强制发 10；实测服务端接受 10 / 20 / 30 / 50。
- **分页**：第 1 页不带 `real_offset`；第 2 页起传 `(page-1)*num`。代码不使用响应里的 `search_params.offset`。
- **内容属性**：返回的是汽水 UGC 音频条目（翻唱 / 搬运也可能出现），`title` / `author_info.name` 不一定等于官方歌曲元数据。
- **封面**：`cover_url` 是抖音图床直链，可按需追加尺寸参数。
- **空结果**：结构异常或 `item_id` 全部为空时返回空列表，不视为请求失败。

---

## 8. 快速验证

仓库内离线契约测试：

```bash
flutter test test/qishui_api_test.dart
```

对应断言：

- `list.first.itemId == '7706108005905319974'`
- `list.first.name == '等你下课（杰伦）'`
- `list.first.singer == '孤独0321'`
- `list.first.durationSeconds == 220`
- `list.first.cover` 包含 `douyinpic.com`
- 空 / 异常结构返回空列表
