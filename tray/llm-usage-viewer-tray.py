#!/usr/bin/env python3
"""AppIndicator (StatusNotifierItem) cho LLM Usage Viewer.

Đưa icon lên thanh trên cùng của GNOME/Ubuntu giống icon Docker/ZCode:
- click trái: mở dashboard (tự bật service nếu đang dừng)
- menu chuột phải: trạng thái, khởi động lại, bật/dừng service, xem log

Chỉ dùng PyGObject/Gio có sẵn trên Ubuntu — không cần cài thêm gói.
"""

import fcntl
import os
import subprocess
import sys
import warnings

import gi

gi.require_version("Gio", "2.0")
from gi.repository import Gio, GLib  # noqa: E402

# Gio.DBusConnection.register_object bị đánh dấu deprecated nhưng bản PyGObject
# trên Ubuntu chưa có register_object_with_closures — ẩn cảnh báo cho log sạch.
warnings.filterwarnings(
    "ignore", message=".*register_object is deprecated.*",
    category=DeprecationWarning)

HERE = os.path.dirname(os.path.abspath(__file__))
ICON_PATH = os.environ.get("LLM_VIEWER_ICON", os.path.join(HERE, "icon.png"))
URL = os.environ.get("LLM_VIEWER_URL", "http://127.0.0.1:3111")
SERVICE = "llm-usage-viewer.service"
SYSTEMCTL = "/usr/bin/systemctl"

ITEM_PATH = "/StatusNotifierItem"
MENU_PATH = "/MenuBar"
WATCHER_NAME = "org.kde.StatusNotifierWatcher"
WATCHER_PATH = "/StatusNotifierWatcher"

DEBUG = os.environ.get("LLM_TRAY_DEBUG") == "1"


def debug(*args):
    if DEBUG:
        print("[tray]", *args, file=sys.stderr)

SNI_XML = """
<interface name="org.kde.StatusNotifierItem">
  <property name="Category" type="s" access="read"/>
  <property name="Id" type="s" access="read"/>
  <property name="Title" type="s" access="read"/>
  <property name="Status" type="s" access="read"/>
  <property name="WindowId" type="i" access="read"/>
  <property name="IconThemePath" type="s" access="read"/>
  <property name="Menu" type="o" access="read"/>
  <property name="ItemIsMenu" type="b" access="read"/>
  <property name="IconName" type="s" access="read"/>
  <property name="IconPixmap" type="a(iiay)" access="read"/>
  <property name="OverlayIconName" type="s" access="read"/>
  <property name="OverlayIconPixmap" type="a(iiay)" access="read"/>
  <property name="AttentionIconName" type="s" access="read"/>
  <property name="AttentionIconPixmap" type="a(iiay)" access="read"/>
  <property name="AttentionMovieName" type="s" access="read"/>
  <method name="ContextMenu">
    <arg name="x" type="i" direction="in"/>
    <arg name="y" type="i" direction="in"/>
  </method>
  <method name="Activate">
    <arg name="x" type="i" direction="in"/>
    <arg name="y" type="i" direction="in"/>
  </method>
  <method name="ProvideXdgActivationToken">
    <arg name="token" type="s" direction="in"/>
  </method>
  <method name="SecondaryActivate">
    <arg name="x" type="i" direction="in"/>
    <arg name="y" type="i" direction="in"/>
  </method>
  <method name="XAyatanaSecondaryActivate">
    <arg name="timestamp" type="u" direction="in"/>
  </method>
  <method name="Scroll">
    <arg name="delta" type="i" direction="in"/>
    <arg name="orientation" type="s" direction="in"/>
  </method>
</interface>
"""

MENU_XML = """
<interface name="com.canonical.dbusmenu">
  <property name="Version" type="u" access="read"/>
  <property name="TextDirection" type="s" access="read"/>
  <property name="Status" type="s" access="read"/>
  <property name="IconThemePath" type="as" access="read"/>
  <method name="GetLayout">
    <arg type="i" name="parentId" direction="in"/>
    <arg type="i" name="recursionDepth" direction="in"/>
    <arg type="as" name="propertyNames" direction="in"/>
    <arg type="u" name="revision" direction="out"/>
    <arg type="(ia{sv}av)" name="layout" direction="out"/>
  </method>
  <method name="GetGroupProperties">
    <arg type="ai" name="ids" direction="in"/>
    <arg type="as" name="propertyNames" direction="in"/>
    <arg type="a(ia{sv})" name="properties" direction="out"/>
  </method>
  <method name="GetProperty">
    <arg type="i" name="id" direction="in"/>
    <arg type="s" name="name" direction="in"/>
    <arg type="v" name="value" direction="out"/>
  </method>
  <method name="Event">
    <arg type="i" name="id" direction="in"/>
    <arg type="s" name="eventId" direction="in"/>
    <arg type="v" name="data" direction="in"/>
    <arg type="u" name="timestamp" direction="in"/>
  </method>
  <method name="EventGroup">
    <arg type="a(isvu)" name="events" direction="in"/>
    <arg type="ai" name="idErrors" direction="out"/>
  </method>
  <method name="AboutToShow">
    <arg type="i" name="id" direction="in"/>
    <arg type="b" name="needUpdate" direction="out"/>
  </method>
  <method name="AboutToShowGroup">
    <arg type="ai" name="ids" direction="in"/>
    <arg type="ai" name="updatesNeeded" direction="out"/>
    <arg type="ai" name="idErrors" direction="out"/>
  </method>
</interface>
"""

ROOT_ID = 0
STATUS_ID = 1
SEP1_ID = 2
OPEN_ID = 3
RESTART_ID = 4
TOGGLE_ID = 5
SEP2_ID = 6
LOG_ID = 7
ALL_IDS = [ROOT_ID, STATUS_ID, SEP1_ID, OPEN_ID, RESTART_ID, TOGGLE_ID,
           SEP2_ID, LOG_ID]
CHILDREN = {ROOT_ID: [STATUS_ID, SEP1_ID, OPEN_ID, RESTART_ID, TOGGLE_ID,
                      SEP2_ID, LOG_ID]}


def v_str(value):
    return GLib.Variant("s", value)


def v_bool(value):
    return GLib.Variant("b", value)


def interface_info(xml):
    node = Gio.DBusNodeInfo.new_for_xml(f"<node>{xml}</node>")
    return node.interfaces[0]


class Tray:
    def __init__(self, connection):
        self.conn = connection
        self.revision = 1
        self.active = self._service_active()
        self._registered = False

        self._sni_info = interface_info(SNI_XML)
        self._menu_info = interface_info(MENU_XML)
        self.conn.register_object(
            ITEM_PATH, self._sni_info,
            self._on_item_method, self._on_item_property, None)
        self.conn.register_object(
            MENU_PATH, self._menu_info,
            self._on_menu_method, self._on_menu_property, None)

        self._watch_watcher()
        self._register_with_watcher()
        self._status_timer = GLib.timeout_add_seconds(15, self._tick)

    # ---------- service state ----------

    def _service_active(self):
        try:
            proc = subprocess.run(
                [SYSTEMCTL, "--user", "is-active", SERVICE],
                capture_output=True, text=True, timeout=3)
            return proc.stdout.strip() == "active"
        except (OSError, subprocess.SubprocessError):
            return False

    def _status_text(self):
        return "● Đang chạy · cổng 3111" if self.active else "○ Đã dừng"

    def _refresh(self):
        active = self._service_active()
        if active != self.active:
            self.active = active
            self.revision += 1
            try:
                self.conn.emit_signal(
                    None, MENU_PATH, "com.canonical.dbusmenu", "LayoutUpdated",
                    GLib.Variant("(ui)", (self.revision, ROOT_ID)))
            except GLib.Error as error:
                print(f"[tray] LayoutUpdated: {error}", file=sys.stderr)
        return GLib.SOURCE_REMOVE

    def _tick(self):
        self._refresh()
        return GLib.SOURCE_CONTINUE

    # ---------- actions ----------

    def _launch_dashboard(self):
        try:
            GLib.spawn_command_line_async(f"xdg-open {URL}")
        except GLib.Error as error:
            self._notify(f"Không mở được dashboard: {error}")

    def _open_dashboard(self):
        if self.active:
            self._launch_dashboard()
            return
        GLib.spawn_command_line_async(
            f"{SYSTEMCTL} --user start {SERVICE}")
        GLib.timeout_add(GLib.PRIORITY_DEFAULT, 2500, self._launch_when_ready)

    def _launch_when_ready(self):
        self._refresh()
        self._launch_dashboard()
        return GLib.SOURCE_REMOVE

    def _restart(self):
        GLib.spawn_command_line_async(
            f"{SYSTEMCTL} --user restart {SERVICE}")
        self._notify("Đang khởi động lại service…")
        GLib.timeout_add(GLib.PRIORITY_DEFAULT, 4000, self._refresh)

    def _toggle(self):
        verb = "stop" if self.active else "start"
        GLib.spawn_command_line_async(
            f"{SYSTEMCTL} --user {verb} {SERVICE}")
        GLib.timeout_add(GLib.PRIORITY_DEFAULT, 2500, self._refresh)

    def _open_log(self):
        GLib.spawn_command_line_async(
            f"gnome-terminal -- bash -lc 'journalctl --user -u {SERVICE} -f'")

    def _notify(self, message):
        try:
            GLib.spawn_command_line_async(
                f"notify-send -a 'LLM Usage Viewer' 'LLM Usage Viewer' "
                f"'{message}'")
        except GLib.Error:
            pass

    def _dispatch(self, item_id):
        if item_id == OPEN_ID:
            self._open_dashboard()
        elif item_id == RESTART_ID:
            self._restart()
        elif item_id == TOGGLE_ID:
            self._toggle()
        elif item_id == LOG_ID:
            self._open_log()

    # ---------- StatusNotifierItem ----------

    def _item_properties(self):
        return {
            "Category": v_str("ApplicationStatus"),
            "Id": v_str("llm-usage-viewer"),
            "Title": v_str("LLM Usage Viewer"),
            "Status": v_str("Active"),
            "WindowId": GLib.Variant("i", 0),
            "IconThemePath": v_str(""),
            "Menu": GLib.Variant("o", MENU_PATH),
            "ItemIsMenu": v_bool(True),
            "IconName": v_str(ICON_PATH),
            "IconPixmap": GLib.Variant("a(iiay)", []),
            "OverlayIconName": v_str(""),
            "OverlayIconPixmap": GLib.Variant("a(iiay)", []),
            "AttentionIconName": v_str(""),
            "AttentionIconPixmap": GLib.Variant("a(iiay)", []),
            "AttentionMovieName": v_str(""),
        }

    def _on_item_property(self, _conn, _sender, _path, _iface, name):
        debug("get property", name, "from", _sender)
        return self._item_properties().get(name)

    def _on_item_method(self, _conn, _sender, _path, _iface, method, params,
                        invocation):
        debug("method", method, "from", _sender)
        if method in ("Activate", "SecondaryActivate"):
            self._open_dashboard()
        invocation.return_value(None)

    # ---------- dbusmenu ----------

    def _menu_properties(self, item_id):
        if item_id == ROOT_ID:
            return {
                "children-display": v_str("submenu"),
                "visible": v_bool(True),
            }
        if item_id == STATUS_ID:
            return {
                "label": v_str(self._status_text()),
                "enabled": v_bool(False),
                "visible": v_bool(True),
            }
        if item_id in (SEP1_ID, SEP2_ID):
            return {"type": v_str("separator"), "visible": v_bool(True)}

        labels = {
            OPEN_ID: "Mở dashboard",
            RESTART_ID: "Khởi động lại service",
            TOGGLE_ID: "Dừng service" if self.active else "Bật service",
            LOG_ID: "Xem log service",
        }
        return {
            "label": v_str(labels[item_id]),
            "type": v_str("standard"),
            "enabled": v_bool(True),
            "visible": v_bool(True),
        }

    def _layout_node(self, item_id, depth):
        child_ids = CHILDREN.get(item_id, [])
        if depth == 0:
            child_ids = []
        next_depth = depth - 1 if depth > 0 else depth
        children = GLib.Variant.new_array(
            GLib.VariantType.new("v"),
            [GLib.Variant("v", self._layout_node(child, next_depth))
             for child in child_ids],
        )
        return GLib.Variant.new_tuple(
            GLib.Variant("i", item_id),
            GLib.Variant("a{sv}", self._menu_properties(item_id)),
            children,
        )

    def _on_menu_property(self, _conn, _sender, _path, _iface, name):
        debug("menu property", name, "from", _sender)
        props = {
            "Version": GLib.Variant("u", 3),
            "TextDirection": v_str("ltr"),
            "Status": v_str("normal"),
            "IconThemePath": GLib.Variant("as", []),
        }
        return props.get(name)

    def _on_menu_method(self, _conn, _sender, _path, _iface, method, params,
                        invocation):
        debug("menu method", method, "from", _sender)
        if method == "GetLayout":
            depth = params.get_child_value(1).get_int32()
            parent = params.get_child_value(0).get_int32()
            invocation.return_value(GLib.Variant.new_tuple(
                GLib.Variant("u", self.revision),
                self._layout_node(parent, depth),
            ))
        elif method == "GetGroupProperties":
            ids = params.get_child_value(0).unpack()
            if not ids:
                ids = ALL_IDS
            invocation.return_value(GLib.Variant.new_tuple(GLib.Variant(
                "a(ia{sv})",
                [(item_id, self._menu_properties(item_id))
                 for item_id in ids if item_id in ALL_IDS],
            )))
        elif method == "GetProperty":
            item_id = params.get_child_value(0).get_int32()
            name = params.get_child_value(1).get_string()
            value = self._menu_properties(item_id).get(name, v_str(""))
            invocation.return_value(GLib.Variant.new_tuple(
                GLib.Variant("v", value)))
        elif method == "Event":
            item_id = params.get_child_value(0).get_int32()
            event = params.get_child_value(1).get_string()
            if event == "clicked":
                self._dispatch(item_id)
            invocation.return_value(None)
        elif method == "EventGroup":
            invocation.return_value(GLib.Variant.new_tuple(
                GLib.Variant("ai", [])))
        elif method == "AboutToShow":
            invocation.return_value(
                GLib.Variant.new_tuple(v_bool(False)))
        elif method == "AboutToShowGroup":
            invocation.return_value(GLib.Variant.new_tuple(
                GLib.Variant("ai", []), GLib.Variant("ai", [])))
        else:
            invocation.return_dbus_error(
                "org.freedesktop.DBus.Error.UnknownMethod", method)

    # ---------- watcher registration ----------

    def _register_with_watcher(self):
        try:
            self.conn.call_sync(
                WATCHER_NAME, WATCHER_PATH, WATCHER_NAME,
                "RegisterStatusNotifierItem",
                GLib.Variant("(s)", (ITEM_PATH,)),
                None, Gio.DBusCallFlags.NONE, -1, None)
            self._registered = True
            print("[tray] registered with StatusNotifierWatcher",
                  file=sys.stderr)
            return GLib.SOURCE_REMOVE
        except GLib.Error as error:
            print(f"[tray] watcher chưa sẵn sàng, thử lại: {error}",
                  file=sys.stderr)
            return GLib.SOURCE_CONTINUE

    def _watch_watcher(self):
        def on_name_owner_changed(_conn, _sender, _path, _iface, _signal,
                                  params, _user_data):
            name, _old, new = params.unpack()
            if name == WATCHER_NAME and new:
                self._register_with_watcher()

        self.conn.signal_subscribe(
            "org.freedesktop.DBus", "org.freedesktop.DBus",
            "NameOwnerChanged", "/org/freedesktop/DBus", WATCHER_NAME,
            Gio.DBusSignalFlags.NONE, on_name_owner_changed)

    def start_registration_retry(self):
        if not self._registered:
            GLib.timeout_add_seconds(5, self._register_with_watcher)


def acquire_single_instance_lock():
    runtime_dir = os.environ.get("XDG_RUNTIME_DIR", "/tmp")
    lock_path = os.path.join(runtime_dir, "llm-usage-viewer-tray.lock")
    handle = open(lock_path, "w")
    try:
        fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        handle.close()
        return None
    return handle


def main():
    lock = acquire_single_instance_lock()
    if lock is None:
        print("[tray] đã có instance khác đang chạy", file=sys.stderr)
        return 0

    connection = Gio.bus_get_sync(Gio.BusType.SESSION, None)
    tray = Tray(connection)
    tray.start_registration_retry()

    loop = GLib.MainLoop()
    try:
        loop.run()
    except KeyboardInterrupt:
        pass
    finally:
        lock.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
