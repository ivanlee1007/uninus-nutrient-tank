"""Slice 3 (RED→GREEN): pure alarm-edge engine.

``compute_actions`` compares previous/current evaluations and produces the
event/service payloads; the Home Assistant runtime only performs the IO.
"""
from custom_components.uninus_nutrient_tank.engine import compute_actions
from custom_components.uninus_nutrient_tank.schema import with_defaults

META = {"tank_id": "01J5TANKENTRYID0000000000", "tank_name": "養液桶 (1-1)"}

OPTIONS = with_defaults({
    "name": "養液桶 (1-1)",
    "do_sensor": "sensor.do",
    "do_low": 1.5,
    "action_service": "notify.persistent_notification",
    "action_data": {"message": "{metric}={value} 低於 {threshold}（{tank_name}）", "grpid": 1},
})


def result(do_alarm=False, values=None, level_low=False, level_high=False):
    return {
        "values": values if values is not None else {"ph": None, "ec": None, "do": 1.05 if do_alarm else 2.1,
                                                      "temp": None, "level": 1.6},
        "alarms": {"ph": False, "ec": False, "do": do_alarm, "temp": False},
        "level_low": level_low,
        "level_high": level_high,
        "relation": "in_band",
    }


def current_alarms(res):
    return {"ph": res["alarms"]["ph"], "ec": res["alarms"]["ec"], "do": res["alarms"]["do"],
            "temp": res["alarms"]["temp"], "level_low": res["level_low"], "level_high": res["level_high"]}


def test_rising_edge_fires_alarm_event_with_service():
    prev, cur = result(False), result(True)
    actions = compute_actions(current_alarms(prev), current_alarms(cur), OPTIONS, META,
                              values=cur["values"])
    kinds = [a["kind"] for a in actions]
    assert kinds == ["event", "service"]
    event = actions[0]
    assert event["event_type"] == "uninus_nutrient_alarm"
    assert event["data"] == {
        "tank_id": META["tank_id"], "tank_name": "養液桶 (1-1)",
        "metric": "do", "direction": "low", "state": "alarm",
        "value": 1.05, "threshold": 1.5,
    }
    service = actions[1]
    assert service["service"] == "notify.persistent_notification"
    assert service["data"] == {"message": "do=1.05 低於 1.5（養液桶 (1-1)）", "grpid": 1}


def test_staying_in_alarm_fires_nothing():
    prev, cur = result(True), result(True)
    assert compute_actions(current_alarms(prev), current_alarms(cur), OPTIONS, META,
                           values=cur["values"]) == []


def test_falling_edge_fires_recovery_event_only():
    prev, cur = result(True), result(False)
    actions = compute_actions(current_alarms(prev), current_alarms(cur), OPTIONS, META,
                              values=cur["values"], prev_values=prev["values"])
    assert [a["kind"] for a in actions] == ["event"]
    assert actions[0]["event_type"] == "uninus_nutrient_recovery"
    assert actions[0]["data"]["state"] == "recovery"
    assert actions[0]["data"]["metric"] == "do"
    assert actions[0]["data"]["direction"] == "low"


def test_level_edges_report_metric_level_with_direction():
    prev = result()
    cur = result(level_low=True)
    cur["values"]["level"] = 0.5
    options = with_defaults({"name": "測試桶", "level_sensor": "sensor.level", "level_alarm_low": 0.8})
    actions = compute_actions(current_alarms(prev), current_alarms(cur), options, META,
                              values=cur["values"])
    assert len(actions) == 1
    assert actions[0]["data"] == {
        "tank_id": META["tank_id"], "tank_name": "養液桶 (1-1)",
        "metric": "level", "direction": "low", "state": "alarm",
        "value": 0.5, "threshold": 0.8,
    }


def test_metric_high_direction_and_threshold():
    options = with_defaults({"name": "t", "ph_sensor": "sensor.ph", "ph_high": 8.2})
    prev = result()
    cur = result(values={"ph": 8.5, "ec": None, "do": None, "temp": None, "level": 1.6})
    cur["alarms"]["ph"] = True
    actions = compute_actions(current_alarms(prev), current_alarms(cur), options, META,
                              values=cur["values"])
    assert actions[0]["data"]["direction"] == "high"
    assert actions[0]["data"]["threshold"] == 8.2


def test_event_disabled_suppresses_events_but_service_still_fires():
    options = with_defaults({**OPTIONS, "event_enabled": False})
    actions = compute_actions(current_alarms(result(False)), current_alarms(result(True)),
                              options, META, values=result(True)["values"])
    assert [a["kind"] for a in actions] == ["service"]


def test_without_service_config_only_event_fires():
    options = with_defaults({k: v for k, v in OPTIONS.items() if k != "action_service"})
    del options["action_data"]
    actions = compute_actions(current_alarms(result(False)), current_alarms(result(True)),
                              options, META, values=result(True)["values"])
    assert [a["kind"] for a in actions] == ["event"]


def test_multiple_rising_edges_ordered_metrics_then_level():
    options = with_defaults({"name": "t", "event_enabled": True})
    prev = {"ph": False, "ec": False, "do": False, "temp": False, "level_low": False, "level_high": False}
    cur = {"ph": True, "ec": False, "do": True, "temp": False, "level_low": False, "level_high": True}
    values = {"ph": 9.0, "ec": None, "do": 0.2, "temp": None, "level": 2.6}
    options = with_defaults({**options, "ph_high": 8.2, "do_low": 1.5, "level_alarm_high": 2.2})
    actions = compute_actions(prev, cur, options, META, values=values)
    assert [a["data"]["metric"] for a in actions] == ["ph", "do", "level"]
    assert [a["data"]["direction"] for a in actions] == ["high", "low", "high"]


def test_compute_actions_accepts_readonly_options():
    from types import MappingProxyType

    options = MappingProxyType({"name": "t", "do_sensor": "sensor.do", "do_low": 1.5})
    meta = MappingProxyType({"tank_id": "x", "tank_name": "t"})
    values = MappingProxyType({"do": 1.0})
    prev = {"ph": False, "ec": False, "do": False, "temp": False,
            "level_low": False, "level_high": False}
    cur = {**prev, "do": True}
    actions = compute_actions(prev, cur, options, meta, values)
    assert actions[0]["kind"] == "event"
    assert actions[0]["data"]["metric"] == "do"


def test_service_data_placeholder_formatting_and_passthrough():
    options = with_defaults({
        "name": "t", "do_sensor": "sensor.do", "do_low": 1.5,
        "action_service": "notify.mobile_app_x",
        "action_data": {"message": "DO {value} mg/L at {tank}", "n": 3, "flag": True},
    })
    actions = compute_actions(current_alarms(result(False)), current_alarms(result(True)),
                              options, META, values=result(True)["values"])
    service = [a for a in actions if a["kind"] == "service"][0]
    assert service["data"]["message"] == "DO 1.05 mg/L at 01J5TANKENTRYID0000000000"
    assert service["data"]["n"] == 3
    assert service["data"]["flag"] is True