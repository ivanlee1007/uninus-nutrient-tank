# UNiNUS Nutrient Tank（養液桶狀態卡）

Home Assistant 整合＋Lovelace 卡片：每個養液桶一個設定條目，提供液位玻璃管動畫、
pH／EC／DO／水溫警戒矩陣、右上角異常標示、補水開關控制，以及「超警戒發事件／呼叫服務」整合。

卡片版面採用方案 C（v3）：寬版左側液位主卡（限寬 340px）＋右側水質區；
窄版堆疊如草圖；極窄時水質卡單欄。玻璃缸動畫 1:1 移植自出貨的
[uninus-water-control](https://github.com/ivanlee1007/uninus-water-control) 卡片。

## 功能

- **液位主卡**：玻璃缸量筒（水位動畫、補水水流、氣泡、漣漪、補水帶刻度標記）、
  大數值（左側雙區 ▲▼ 方向指示）、與補水門檻的關係文字、量程／補水帶／告警資訊面板（同一區塊）。
- **水質矩陣**：pH、EC、DO、水溫四卡——數值動畫、警戒帶流光、標記點呼吸光暈、變化閃光（迴圈至下次變化）、數值左側雙區 ▲▼ 方向指示（綠升・琥珀降、持續到下次變化）、狀態 pill
  （正常／過高／過低／無讀值／未綁定）、警戒範圍條。
- **右上角異常區**：每個生效中的異常一枚 pill（液位過低／過高、補水中、
  pH/EC/DO/水溫警戒），超過兩枚水質異常以 `+N` 收合；全正常時顯示「所有警戒正常」。
- **補水開關**：綁定 `switch.*` 後直接在卡片上開關。
- **警戒整合**：數值跨越門檻的「邊緣瞬間」觸發 HA 事件，並（若已設定）呼叫既有
  service／automation；恢復時發恢復事件。後端同時投射六個 binary sensor。
- **寬度自適應**：container query，依卡片自身寬度調整（≥720px 左右分欄）。
- **深色模式**：跟隨 HA 主題。

## 安裝

### HACS（自訂 repository）

1. HACS → 三選單 → Custom repositories → 加入
   `https://github.com/ivanlee1007/uninus-nutrient-tank`（類別：Integration）。
2. 安裝「UNiNUS Nutrient Tank」→ 重新啟動 Home Assistant。
3. 卡片資源會自動註冊（`/uninus_nutrient_tank/dashboard.js`），無需手動加入。

### 手動

將 `custom_components/uninus_nutrient_tank/` 複製到 HA 設定目錄的
`custom_components/`，重新啟動。

## 設定

1. **設定與服務 → 新增整合 → UNiNUS Nutrient Tank**：必填「養液桶名稱」，
   其他欄位（感測器綁定、量程、補水帶、警戒門檻、事件／服務）皆可選，
   之後可在條目的「設定」流程或卡片編輯器修改。
2. **新增卡片**：搜尋「UNiNUS Nutrient Tank」，或 YAML：

```yaml
type: custom:nutrient-tank-card
entry: <entry_id>        # 可省略；只有一個條目時自動綁定，多條目時卡片內選擇
title: 養液桶 (1-1)       # 可省略；覆寫顯示名稱
switch_position: top     # 可省略；補水開關位置：bottom（預設，卡片底部）或 top（標題列右上）
```

3. **卡片編輯器**：儀表板編輯模式 → 卡片鉛筆圖示 →「顯示」→「顯示模式」與「補水開關位置」。
   選好後用儀表板的「儲存」保留變更。同一養液桶的不同卡片可各自選模式；切換不改變感測器綁定、警戒門檻或補水設定。
   其餘養液桶欄位與後台「設定」流程共用欄位結構（後端下發 `fields`＋`field_types`，儲存走 CAS）。清空欄位＝清除該項。

   | 顯示模式 | YAML `display_mode` | 表現 |
   | --- | --- | --- |
   | 標準（原版） | `standard` | 預設；既有卡片不變 |
   | 緊密・原卡動態 | `compact` | 保留玻璃桶、水流、讀值升降與警戒標記 |
   | 緊密・淡色水位 | `compact_tide` | 水質區塊的底色隨讀值升降 |
   | 緊密・前值留影 | `compact_echo` | 在警戒條上對照目前與上一筆位置 |

   | 補水開關位置 | YAML `switch_position` | 表現 |
   | --- | --- | --- |
   | 底下（預設） | `bottom` | 卡片底部的補水開關列；標準＝原本開關列、緊密＝精細開關列 |
   | 右上 | `top` | 標題列右側的補水開關；標準＝小型開關晶片（底部列隱藏、卡片更矮）、緊密＝原本緊密開關 |
   | 網格 tile | `tile` | 與 pH／EC／水溫同格線的「補水開關」卡片（中性灰藍主色＝控制項），自動隨矩陣排版；底部列隱藏。只有 toggle 可點 |

   開關位置套用於**所有顯示模式**（含緊密模式），三種位置的功能相同（點擊 toggle 即開/關補水開關），補水進行中標題列會顯示「補水中」標記。
   同樣是每張卡片各自的設定。注意：未設定此選項的既有卡片預設為「底下」。

### 欄位一覽

| 分組 | 欄位 |
|---|---|
| 名稱 | `name`（必填）、`subtitle`（副標題，作物等資訊寫這裡） |
| 感測器 | `ph_sensor`、`ec_sensor`、`do_sensor`、`temp_sensor`、`level_sensor`、`refill_switch` |
| 液位 | `scale_max`（量程上限 m）、`refill_low`／`refill_high`（補水帶 m）、`level_alarm_low`／`level_alarm_high`（告警 m） |
| 水質警戒 | `ph_low/high`＋`ph_enabled`、`ec_*`、`do_*`、`temp_*`（門檻以感測器自身單位輸入） |
| 整合 | `event_enabled`、`event_type`、`recovery_event_type`、`action_service`、`action_data` |

液位感測器支援 `m`／`cm`／`mm`（自動換算為 m）；未知單位→顯示「無讀值」，
不會被當成正常或告警。

## 警戒行為（後端，權威）

每個綁定且設定了門檻的項目，在**狀態跨越門檻的瞬間**：

- 發事件（預設類型可改）：
  - 警報：`uninus_nutrient_alarm`
  - 恢復：`uninus_nutrient_recovery`
- 事件資料：`tank_id`、`tank_name`、`metric`（`ph|ec|do|temp|level`）、
  `direction`（`low|high`）、`state`（`alarm|recovery`）、`value`、`threshold`。
- 若設定 `action_service`（如 `notify.persistent_notification`），警報邊緣同時呼叫；
  `action_data` 字串值支援佔位符：`{tank}`、`{tank_id}`、`{name}`、`{tank_name}`、
  `{metric}`、`{direction}`、`{value}`、`{threshold}`。

Automation 範例：

```yaml
automation:
  - alias: 養液桶 DO 過低簡訊
    trigger:
      - platform: event
        event_type: uninus_nutrient_alarm
        event_data:
          metric: do
          direction: low
    action:
      - service: notify.persistent_notification
        data:
          message: "DO 過低：{{ trigger.event.data.value }} mg/L"
```

每個條目同時投射六個固定 binary sensor（pH／EC／DO／水溫／液位過低／液位過高，
device class `problem`）：未綁定或讀值無法解析時為 **unavailable**（不會偽裝成正常）。

## WebSocket API（卡片編輯器用，需管理員）

| 命令 | 要求 | 回傳 |
|---|---|---|
| `uninus_nutrient_tank/entries_get` | `version:1` | `entries:[{entry_id,name,loaded}]` |
| `uninus_nutrient_tank/config_get` | `version:1, entry_id` | `revision, tank, fields, field_types` |
| `uninus_nutrient_tank/config_save` | `version:1, entry_id, if_revision, changes` | `revision, tank` |

`changes` 值依共用欄位結構；`null`＝清除。錯誤碼：`unauthorized`、
`entry_not_loaded`、`settings_unavailable`、`stale_revision`、`invalid_format`
（含逐欄位訊息）。詳見 [docs/CARD-SETTINGS-WIRE.md](docs/CARD-SETTINGS-WIRE.md)。

## 開發

```bash
# 單元測試（純邏輯，不需 HA 實例）
python -m pytest tests/ -q
# 卡片語法檢查
node --check custom_components/uninus_nutrient_tank/dashboard.js
```

架構分層（純邏輯／runtime／transport）見
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。

## 部署到測試機

複製 `custom_components/uninus_nutrient_tank/` 到測試機
（`http://192.168.1.223:8123`）的 `custom_components/` 後重新啟動；
卡片資源自動收斂註冊。正式站（`.222`）勿用於驗證。

## 授權

Apache License 2.0 — 見 [LICENSE](LICENSE)。