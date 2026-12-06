# 卡片設定 Wire 契約（v1）

卡片編輯器與後端之間的 WebSocket 契約。所有命令需**管理員**
（active、非 system_generated、refresh token 相符），否則 `unauthorized`。

## `uninus_nutrient_tank/entries_get`

```jsonc
// →
{"type": "uninus_nutrient_tank/entries_get", "version": 1}
// ←
{"version": 1, "entries": [
  {"entry_id": "01J5…", "name": "養液桶 (1-1)", "loaded": true}
]}
```

卡片用：未指定 `entry` 時列示條目；單一筆自動綁定。

## `uninus_nutrient_tank/config_get`

```jsonc
// →
{"type": "uninus_nutrient_tank/config_get", "version": 1, "entry_id": "01J5…"}
// ←
{"version": 1,
 "entry_id": "01J5…",
 "revision": "sha256-hex…",          // 內容指標（CAS）
 "tank": {"name": "養液桶 (1-1)", "event_type": "uninus_nutrient_alarm", …},
 "fields": ["action_data", "name", …],   // 共用欄位表（sorted）
 "field_types": {"name": "text", "ph_sensor": "entity", "scale_max": "number",
                 "event_enabled": "bool", "action_service": "service",
                 "action_data": "json", "refill_switch": "switch", …}}
```

`tank` 已套用 runtime 預設值（`with_defaults`）；`field_types` 由
`schema.FIELD_TYPES` 下發——卡片編輯器據此生成輸入，**不自帶第二份欄位定義**。
編輯器元素（`nutrient-tank-card-editor`）由 HA 原生卡片編輯器對話框承載
（`getConfigElement()`，與 uninus-water-control 相同模式）：對話框注入
`hass`/`setConfig`，後端設定經本契約存取，條目綁定（YAML `entry:`）則經
`config-changed` 提交。

## `uninus_nutrient_tank/config_save`

```jsonc
// →
{"type": "uninus_nutrient_tank/config_save", "version": 1,
 "entry_id": "01J5…",
 "if_revision": "sha256-hex…",       // 來自最近一次 config_get
 "changes": {"subtitle": "葉萵苣", "do_low": 1.5, "action_data": null}}
// ←
{"version": 1, "entry_id": "01J5…", "revision": "sha256-hex…", "tank": {…}}
```

語意：

- `changes` 只含要改的欄位；`null`＝清除該欄。
- 後端先驗 `if_revision`（stale→`stale_revision`，不改動任何資料），
  再 `validate_changes` 原子合併＋驗證（任一欄失敗→`invalid_format`，
  錯誤訊息含逐欄位原因，整批拒絕）。
- 寫入成功後**讀回** `entry.data` 確認一致；不一致→`settings_unavailable`。
- 原生 Options Flow 與卡片編輯器寫入同一份 `entry.data`；runtime 的
  update listener 即時重評估（門檻變更時依邊緣規則正常觸發）。

## 錯誤碼

| code | 含意 |
|---|---|
| `unauthorized` | 非管理員／token 失效 |
| `entry_not_loaded` | 條目不存在、網域不符或未載入 |
| `settings_unavailable` | stored data 驗證失敗（損毀）或讀回不一致 |
| `stale_revision` | revision 不符（他人已修改），請重載後重試 |
| `invalid_format` | changes 驗證失敗（訊息含逐欄位原因） |

## 欄位型別（`field_types`）

`entity`（`*_sensor`）、`switch`（`refill_switch`）、`number`（量程/補水帶/
告警/水質門檻）、`bool`（`*_enabled`）、`service`（`action_service`）、
`json`（`action_data`）、`text`（名稱/副標/事件類型）。
完整欄位與驗證規則以 `custom_components/uninus_nutrient_tank/schema.py`
的 `FIELDS` 為唯一來源。

## 設定變更廣播事件（`uninus_nutrient_tank_updated`）

每當儲存的設定變更（卡片編輯器 WS 儲存、原生 Options 流程、重新命名），
runtime 在 HA 事件匯流排發送一個事件（單一 choke point：條目更新
監聽器）：

```jsonc
{"event_type": "uninus_nutrient_tank_updated", "data": {"entry_id": "<entry_id>"}}
```

卡片以 `hass.connection.subscribeEvents` 訂閱，收到後立即重抓該條目設定
（繞過 60 秒 TTL 快取）——對話框右側預覽因此儲存後即時更新。編輯器自身
儲存後會重新讀回確認，不訂閱此事件。

## 原生表單元件（編輯器）

編輯器元素在 Lovelace 編輯器對話框內升級為 HA 原生元件（非 HA 環境退回
純文字輸入欄位）：`entity`/`switch` → `ha-entity-picker`（網域過濾）；
多條目 → `ha-selector` 下拉；`bool` → `ha-switch`；`service`＋`json` →
`ha-service-control`（服務選擇＋各服務原生參數欄位，值為
`{action, target, data}`）。儲存映射：`action` → `action_service`、
`data`＋`target` 合併 → `action_data`——引擎的
`async_call(domain, service, data)` 對 service_data 內的 target 鍵
（entity_id/area_id/…）效果相同。