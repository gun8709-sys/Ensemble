package com.aicompany.mobile;

import android.content.Context;
import android.content.SharedPreferences;

/** 페어링 정보. 앱 전용 저장소에만 두고 백업에서 제외한다(매니페스트 참고). */
final class Store {
    private Store() {}
    static SharedPreferences prefs(Context c) { return c.getSharedPreferences("pairing", Context.MODE_PRIVATE); }
    static boolean paired(Context c) { return prefs(c).contains("token"); }
    static String[] hosts(Context c) {
        String last = prefs(c).getString("lastHost", "");
        String[] all = prefs(c).getString("hosts", "").split(",");
        if (last.isEmpty()) return all;
        java.util.ArrayList<String> ordered = new java.util.ArrayList<>();
        ordered.add(last);
        for (String h : all) if (!h.isEmpty() && !h.equals(last)) ordered.add(h);
        return ordered.toArray(new String[0]);
    }
    static int port(Context c) { return prefs(c).getInt("port", 47820); }
    static String fingerprint(Context c) { return prefs(c).getString("fp", ""); }
    static String token(Context c) { return prefs(c).getString("token", ""); }
    static String computer(Context c) { return prefs(c).getString("computer", ""); }
    static void save(Context c, String hosts, int port, String fp, String token, String computer, String host) {
        prefs(c).edit().putString("hosts", hosts).putInt("port", port).putString("fp", fp.toLowerCase(java.util.Locale.ROOT))
                .putString("token", token).putString("computer", computer).putString("lastHost", host).apply();
    }
    static void remember(Context c, String host) { prefs(c).edit().putString("lastHost", host).apply(); }
    static void addHost(Context c, String host) {
        String hosts = prefs(c).getString("hosts", "");
        for (String h : hosts.split(",")) if (h.equals(host)) return;
        prefs(c).edit().putString("hosts", hosts.isEmpty() ? host : hosts + "," + host).apply();
    }
    /** NAS 중계 접속 정보(이 기기 전용 키). PC가 페어링 때나 같은 Wi-Fi 접속 때 알려 준다. 없으면 null을 저장해 지운다. */
    static void saveRelay(Context c, org.json.JSONObject r) {
        SharedPreferences.Editor editor = prefs(c).edit();
        if (r == null || r.optString("host").isEmpty() || r.optString("key").length() != 64) {
            editor.remove("relayHost").remove("relayLanHost").remove("relayPort")
                    .remove("relayPc").remove("relayDevice").remove("relayKey").apply();
            return;
        }
        editor.putString("relayHost", r.optString("host")).putString("relayLanHost", r.optString("lanHost"))
                .putInt("relayPort", r.optInt("port", 47821)).putString("relayPc", r.optString("pc"))
                .putString("relayDevice", r.optString("device")).putString("relayKey", r.optString("key")).apply();
    }
    static boolean hasRelay(Context c) { return !prefs(c).getString("relayHost", "").isEmpty() && prefs(c).getString("relayKey", "").length() == 64; }
    static String relayHost(Context c) { return prefs(c).getString("relayHost", ""); }
    static String relayLanHost(Context c) { return prefs(c).getString("relayLanHost", ""); }
    static int relayPort(Context c) { return prefs(c).getInt("relayPort", 47821); }
    static String relayPc(Context c) { return prefs(c).getString("relayPc", ""); }
    static String relayDevice(Context c) { return prefs(c).getString("relayDevice", ""); }
    static String relayKey(Context c) { return prefs(c).getString("relayKey", ""); }
    static void clear(Context c) { prefs(c).edit().clear().apply(); }
}
