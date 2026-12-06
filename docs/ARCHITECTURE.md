# 架構（ARCHITECTURE）

三個責任層，沿用出貨的 uninus-water-control 分層原則：純邏輯可離線單元測試，
HA 接合層保持薄。

## 1. 純邏輯（無 HA import，pytest 直接測）

| 模組 | 責任 |
|---|---|
| `schema.py` | **唯一欄位結構**：`FIELDS`（30 欄 checker）、`FIELD_TYPES`（UI 型別）、`DEFAULTS`、`validate`／`validate_changes`（原子合併、跨欄規則）、`revision`（CAS 內容指標）、`with_defaults` |
| `alarm.py` | 門檻評估：`parse_number`／`parse_level`（m/cm/mm）、`evaluate(options, states)` → values／alarms／level_low／level_high／relation。無法解析的讀值＝`None`，永不告警也永不當成正常 |
| `engine.py` | 邊緣引擎：`compute_actions(prev, cur, options, meta, values, prev_values)` → 事件／服務 payload 清單（警報邊緣＝事件＋服務；恢復邊緣＝僅事件；順序：metrics→level_low→level_high） |
| `api.py`（純核） | `is_active_admin`、`apply_save`（先驗 revision 再原子合併；`SaveError("stale_revision")`／`SchemaError`） |

## 2. Runtime（HA 接合）

- `__init__.py`
  - `async_setup`：註冊 WS 命令、`/{DOMAIN}/dashboard.js` 檢視、
    Lovelace 資源收斂（有界重試，出貨模式）。
  - `TankRuntime`：快照綁定 entity → `alarm.evaluate` → `engine.compute_actions` →
    fire events／call services；同步評估（listener 不會交錯邊緣）；
    `state_changed` 過濾監聽＋`add_update_listener`（原生 Options 改了 data 也即時生效）。
  - 條目生命週期：setup 先 `validate(entry.data)`（損毀→`ConfigEntryError`）、
    unload 先停 listener 再卸平台、最後條目移除時清資源。
- `binary_sensor.py`：六個**固定** binary sensor（ph/ec/do/temp/level_low/level_high）。
  固定集合＝綁定變更不會造成 entity 新增/移除的 churn；`available`＝已綁定且最後讀值可解析
  （unavailable ≠ 正常）；`is_on` 由 runtime 推送（`should_poll=False`）。

## 3. Transport（設定寫入路徑，全部同一驗證邊界）

- **原生 Config Flow**（`config_flow.py`）：新增條目；**Options Flow** 寫回
  `entry.data`（`async_update_entry`）——設定單一來源，無 options/data 雙源。
- **WS API**（`api.py` handler）：`entries_get`／`config_get`／`config_save`，
  管理員＋active＋非 system 帳號；CAS（`if_revision`）；讀回確認。
- **卡片**（`dashboard.js`）：vanilla HTMLElement（出貨卡片同款模式，無 Lit 依賴）；
  編輯器由後端下發的 `fields`＋`field_types` 生成輸入，驗證一律在後端；
  顯示層僅鏡像 `alarm.py` 規則（`evalDisplay`），權威在後端。

## 資料流

```
感測器 states ──state_changed──▶ TankRuntime.evaluate
                                   │ alarm.evaluate（綁定＋門檻→alarms/values/relation）
                                   │ engine.compute_actions（prev vs cur → 邊緣）
                                   ├─▶ bus.async_fire(alarm/recovery event)
                                   ├─▶ services.async_call(action_service, 佔位符替換)
                                   └─▶ binary_sensor states（推送）
卡片 ◀──hass.states（顯示鏡像）＋ config_get（欄位結構/CAS revision）
卡片編輯器 ──config_save(changes, if_revision)──▶ apply_save ──▶ async_update_entry(data)
                                   │
原生 Options Flow ──async_update_entry(data)──▶ update listener ──▶ 即時重評估
```

## 關鍵決策

1. **設定存 `entry.data`**：Options Flow 與 WS API 都寫 data，單一來源；
   `entry.data` 即「後端設定」，卡片只讀。
2. **驗證只有一條邊界**：任何寫入路徑最終都過 `schema.validate`；
   卡片/流程不各自實作驗證。
3. **CAS 而非 lock**：`revision`＝選項內容 sha256；stale 時拒絕並要求重載，
   與出貨卡片設定 wire 一致。
4. **固定六個 binary sensor**：避免綁定變更造成 entity 增減與 registry churn。
5. **誠實語意**：unavailable 讀值不告警、不顯示正常；未知液位單位→無讀值。
6. **卡片無 Lit 依賴**：與出貨卡片一致的 vanilla HTMLElement＋shadow DOM＋
   targeted update（保留 CSS 過渡/動畫）；所有動態值經 `esc()` 插入。