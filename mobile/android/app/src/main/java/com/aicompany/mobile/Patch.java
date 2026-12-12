/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

package com.aicompany.mobile;

import android.content.Context;
import android.content.SharedPreferences;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.Closeable;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.HashMap;
import java.util.Map;
import org.json.JSONObject;

/**
 * 화면 패치: 앱을 다시 설치하지 않고 NAS 중계에서 화면(웹 묶음)을 받아 바꾼다.
 *
 * - 받기: 중계에 "ENS1 PPAT …"(이 기기 전용 키로 서명)로 붙어 mobile.json 을 받고, 앱 안의 공개키로 서명을 확인한 뒤
 *   새 묶음이면 "GET patch" 로 받는다. 크기·SHA-256·풀어 낸 파일 지문까지 맞아야 준비(staged)한다.
 * - 적용: 준비된 묶음은 다음에 앱을 열 때(또는 화면의 "지금 적용") 켠다. 켠 뒤 처음 뜬 화면이 20초 안에
 *   patchReady 를 부르지 않으면(화면이 깨졌다고 보고) 이전 화면으로 되돌리고 그 묶음은 다시 쓰지 않는다.
 * - 쓰기: PC 가 알려 준 화면 정보(/remote/hello)와 약속 번호(api)가 같고, 패치가 더 새 화면이거나 같은 내용일 때만
 *   PC 화면 대신 휴대폰에 받아 둔 화면을 쓴다(shouldInterceptRequest). 아니면 늘 PC 화면을 쓴다.
 */
final class Patch {
    private Patch() {}

    static final String NONE = "none", LATEST = "latest", STAGED = "staged", NEEDS_SHELL = "needs-shell";
    private static final SecureRandom RANDOM = new SecureRandom();
    private static final String CSP = "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'";

    /** 지금 연결한 PC 의 화면 정보(hello). null 이면 모름 → 패치를 쓰지 않는다. */
    private static volatile JSONObject pc;
    /** 이번 연결에서 쓰는 패치 폴더 이름. null 이면 PC 화면. */
    private static volatile String serving;
    /** 시험 중인 패치 화면을 실제로 띄웠는지. */
    static volatile boolean trialShown;

    static SharedPreferences prefs(Context c) { return c.getSharedPreferences("patch", Context.MODE_PRIVATE); }
    static File root(Context c) { return new File(c.getFilesDir(), "patches"); }

    /** 받아 둔 묶음의 정보(meta.json). 없으면 null. */
    static JSONObject meta(Context c, String dir) {
        if (dir == null || dir.isEmpty()) return null;
        File file = new File(new File(root(c), dir), "meta.json");
        try (InputStream in = new FileInputStream(file)) { return new JSONObject(new String(Net.readAll(in), StandardCharsets.UTF_8)); } catch (Exception e) { return null; }
    }

    // ---- 고르기 ----

    /** PC 에 붙을 때마다 부른다. hello 가 null 이면(옛 PC·확인 실패) PC 화면을 쓴다. */
    static void choose(Context c, JSONObject hello) {
        pc = hello;
        serving = pick(c);
    }

    static String pick(Context c) {
        JSONObject hello = pc;
        String active = prefs(c).getString("active", "");
        JSONObject m = meta(c, active);
        if (hello == null || m == null || !hello.has("mobileApi")) return null;
        if (m.optInt("api", -1) != hello.optInt("mobileApi", -2)) return null;
        if (m.optInt("minShell", 0) > BuildConfig.VERSION_CODE) return null;
        boolean newer = m.optInt("ui", 0) > hello.optInt("mobileUi", 0);
        boolean same = m.optString("hash").equals(hello.optString("mobileHash"));
        return newer || same ? active : null;
    }

    static boolean servingPatch() { return serving != null; }

    private static String mime(String name) {
        String lower = name.toLowerCase(java.util.Locale.ROOT);
        if (lower.endsWith(".html")) return "text/html";
        if (lower.endsWith(".js")) return "text/javascript";
        if (lower.endsWith(".css")) return "text/css";
        if (lower.endsWith(".json")) return "application/json";
        if (lower.endsWith(".svg")) return "image/svg+xml";
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".webp")) return "image/webp";
        if (lower.endsWith(".woff2")) return "font/woff2";
        return "application/octet-stream";
    }

    /** PC 의 /m/… 요청을 받아 둔 화면 파일로 돌려준다. 패치를 쓰지 않거나 그런 파일이 없으면 null(그대로 PC 에서 받음). */
    static WebResourceResponse serve(Context c, String base, WebResourceRequest request) {
        String dir = serving;
        if (dir == null || base == null || !"GET".equalsIgnoreCase(request.getMethod())) return null;
        String url = request.getUrl().toString();
        if (!url.startsWith(base + "/m")) return null;
        String path = request.getUrl().getPath();
        if (path == null) return null;
        String name = path.equals("/m") || path.equals("/m/") ? "index.html" : path.startsWith("/m/") ? path.substring(3) : null;
        if (name == null || !PatchFormat.NAME.matcher(name).matches() || name.equals("meta.json")) return null;
        File file = new File(new File(root(c), dir), name);
        if (!file.isFile()) return null;
        try {
            Map<String, String> headers = new HashMap<>();
            headers.put("Cache-Control", "no-cache");
            headers.put("Content-Security-Policy", CSP);
            headers.put("X-Content-Type-Options", "nosniff");
            headers.put("Referrer-Policy", "no-referrer");
            if (name.equals("index.html") && prefs(c).getBoolean("trial", false)) trialShown = true;
            String type = mime(name);
            return new WebResourceResponse(type, type.startsWith("text/") || type.endsWith("json") ? "UTF-8" : null, 200, "OK", headers, new FileInputStream(file));
        } catch (Exception e) {
            return null;
        }
    }

    // ---- 켜기·되돌리기 ----

    /** 준비된 묶음을 켠다(시험 중으로). 켰으면 true. */
    static synchronized boolean activateStaged(Context c) {
        SharedPreferences p = prefs(c);
        String staged = p.getString("staged", "");
        if (staged.isEmpty()) return false;
        if (meta(c, staged) == null) { p.edit().remove("staged").apply(); return false; }
        p.edit().putString("previous", p.getString("active", "")).putString("active", staged).remove("staged").putBoolean("trial", true).apply();
        trialShown = false;
        serving = pick(c);
        return true;
    }

    /** 화면이 제대로 떴다고 알려 왔다. 시험 중이던 묶음을 굳힌다. */
    static synchronized void confirm(Context c) {
        if (serving != null && trialShown && prefs(c).getBoolean("trial", false)) prefs(c).edit().putBoolean("trial", false).apply();
    }

    static boolean onTrial(Context c) { return serving != null && trialShown && prefs(c).getBoolean("trial", false); }

    /** 시험 중인 묶음이 화면을 띄우지 못했다. 이전 묶음(없으면 PC 화면)으로 되돌리고, 그 묶음은 다시 쓰지 않는다. */
    static synchronized boolean rollback(Context c) {
        SharedPreferences p = prefs(c);
        if (!p.getBoolean("trial", false)) return false;
        String failed = p.getString("active", "");
        String bad = p.getString("bad", "");
        p.edit().putString("bad", bad.isEmpty() ? failed : bad + "," + failed).putString("active", p.getString("previous", "")).remove("previous").putBoolean("trial", false).putString("lastError", "화면 " + failed + " 이(가) 뜨지 않아 이전 화면으로 되돌렸습니다.").apply();
        trialShown = false;
        serving = pick(c);
        return true;
    }

    private static boolean isBad(Context c, String dir) {
        for (String x : prefs(c).getString("bad", "").split(",")) if (x.equals(dir)) return true;
        return false;
    }

    // ---- 받기 ----

    /** NAS 중계의 화면 패치 통로. RELEASE 를 받고 서명을 확인한 상태로 열린다. */
    static final class Channel implements Closeable {
        final Socket socket;
        final InputStream in;
        final JSONObject manifest;
        Channel(Socket socket, InputStream in, JSONObject manifest) { this.socket = socket; this.in = in; this.manifest = manifest; }

        /** kind(patch|shell) 파일을 받아 크기·SHA-256 을 맞춰 본다. */
        void fetch(String kind, File out) throws Exception { fetch(kind, out, null); }

        /** onProgress 가 있으면 받은 만큼(0~100%)을 알린다(%가 바뀔 때만). */
        void fetch(String kind, File out, java.util.function.IntConsumer onProgress) throws Exception {
            JSONObject file = manifest.optJSONObject("files") == null ? null : manifest.getJSONObject("files").optJSONObject(kind);
            if (file == null) throw new IOException("NAS에 " + kind + " 파일이 없습니다.");
            long size = file.optLong("size", -1);
            if (size <= 0 || size > 200L * 1024 * 1024) throw new IOException("파일 크기 정보가 이상합니다.");
            socket.getOutputStream().write(("GET " + kind + "\n").getBytes(StandardCharsets.UTF_8));
            if (!line(in, 64).equals("FILE " + size)) throw new IOException("NAS에서 파일을 받지 못했습니다.");
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            long total = 0, deadline = System.currentTimeMillis() + 10 * 60_000L;
            try (FileOutputStream f = new FileOutputStream(out)) {
                byte[] buf = new byte[65536];
                int shown = -1;
                for (int read; total < size && (read = in.read(buf, 0, (int) Math.min(buf.length, size - total))) > 0; ) {
                    f.write(buf, 0, read);
                    digest.update(buf, 0, read);
                    total += read;
                    int percent = (int) (total * 100 / size);
                    if (onProgress != null && percent != shown) { shown = percent; onProgress.accept(percent); }
                    if (System.currentTimeMillis() > deadline) throw new IOException("받는 시간이 너무 오래 걸려 멈췄습니다.");
                }
            } catch (Exception e) { out.delete(); throw e; }
            if (total != size || !PatchFormat.hex(digest.digest()).equals(file.optString("sha256"))) { out.delete(); throw new IOException("받은 파일이 깨졌습니다(해시 불일치)."); }
        }

        @Override public void close() { try { socket.close(); } catch (Exception ignored) {} }
    }

    /** 중계에 붙어 서명을 확인한 화면 패치 정보를 받는다. NAS 에 아직 아무것도 없으면 null. */
    static Channel open(Context c) throws Exception {
        if (BuildConfig.PATCH_KEY.isEmpty()) throw new IOException("이 앱에는 화면 패치 확인 키가 없습니다.");
        if (!Store.hasRelay(c)) throw new IOException("NAS 중계 정보가 없습니다. 집 Wi-Fi에서 PC에 한 번 연결하면 받아 둡니다.");
        byte[] n = new byte[16];
        RANDOM.nextBytes(n);
        String nonce = PatchFormat.hex(n), pcId = Store.relayPc(c), device = Store.relayDevice(c);
        long seconds = System.currentTimeMillis() / 1000;
        String hello = "ENS1 PPAT " + pcId + " " + device + " " + seconds + " " + nonce + " " + Tunnel.hmac(Store.relayKey(c), "ppat|" + pcId + "|" + device + "|" + seconds + "|" + nonce) + "\n";
        Socket s = connectRelay(Store.relayLanHost(c), Store.relayHost(c), Store.relayPort(c));
        try {
            s.setSoTimeout(30000);
            s.getOutputStream().write(hello.getBytes(StandardCharsets.UTF_8));
            InputStream in = new BufferedInputStream(s.getInputStream());
            String first = line(in, 1 << 20);
            if (first.isEmpty()) throw new IOException("NAS 중계가 받지 않았습니다. 중계가 화면 패치를 아직 모르거나, 이 휴대폰이 PC에서 연결이 끊겼을 수 있습니다.");
            if (first.equals("WAIT")) throw new IOException("방금 확인했습니다. 잠시 뒤 다시 하세요.");
            if (first.equals("NONE")) { s.close(); return null; }
            if (!first.startsWith("RELEASE ")) throw new IOException("NAS 중계 응답을 알 수 없습니다.");
            JSONObject release = new JSONObject(new String(android.util.Base64.decode(first.substring(8), android.util.Base64.DEFAULT), StandardCharsets.UTF_8));
            String text = release.getString("manifest");
            if (!PatchFormat.verify(text, release.optString("signature"), BuildConfig.PATCH_KEY)) throw new IOException("화면 패치 서명이 맞지 않아 받지 않았습니다.");
            JSONObject manifest = new JSONObject(text);
            if (!"mobile-patch".equals(manifest.optString("kind"))) throw new IOException("화면 패치 정보가 아닙니다.");
            return new Channel(s, in, manifest);
        } catch (Exception e) {
            try { s.close(); } catch (Exception ignored) {}
            throw e;
        }
    }

    /** 집 Wi-Fi에서는 내부 주소로 붙고, 닿지 않으면 외부 주소로 다시 시도한다. */
    private static Socket connectRelay(String lanHost, String host, int port) throws IOException {
        if (!lanHost.isEmpty() && !lanHost.equalsIgnoreCase(host)) {
            try {
                return connect(lanHost, port, 2000);
            } catch (IOException ignored) {
                // 외부 네트워크에서는 내부 주소에 닿지 않을 수 있다.
            }
        }
        return connect(host, port, 8000);
    }

    private static Socket connect(String host, int port, int timeout) throws IOException {
        Socket socket = new Socket();
        try {
            socket.connect(new InetSocketAddress(host, port), timeout);
            return socket;
        } catch (IOException e) {
            try { socket.close(); } catch (IOException closeError) { e.addSuppressed(closeError); }
            throw e;
        }
    }

    /**
     * NAS 에서 새 화면 패치를 확인하고, 있으면 받아 준비해 둔다.
     * 돌려주는 값: NONE(NAS 에 없음) · LATEST(이미 받음) · STAGED(새로 받아 둠) · NEEDS_SHELL(새 앱이 있어야 쓸 수 있음).
     * 새 앱(shell) 정보가 있으면 함께 적어 둔다(메뉴의 "새 앱 받기").
     */
    static synchronized String check(Context c) throws Exception {
        SharedPreferences p = prefs(c);
        p.edit().putLong("lastCheck", System.currentTimeMillis()).apply();
        try (Channel channel = open(c)) {
            if (channel == null) { p.edit().remove("lastError").apply(); return NONE; }
            JSONObject m = channel.manifest;
            JSONObject shell = m.optJSONObject("files") == null ? null : m.getJSONObject("files").optJSONObject("shell");
            SharedPreferences.Editor e = p.edit().remove("lastError");
            if (shell != null && shell.optInt("versionCode", 0) > BuildConfig.VERSION_CODE) e.putString("shellVersion", shell.optString("version")).putInt("shellCode", shell.optInt("versionCode"));
            else e.remove("shellVersion").remove("shellCode");
            e.apply();
            AppUpdate.offer(c);
            if (m.optInt("minShell", 0) > BuildConfig.VERSION_CODE) return NEEDS_SHELL;
            String hash = m.optString("hash");
            if (!hash.matches("[0-9a-f]{64}")) throw new IOException("화면 패치 정보가 이상합니다.");
            String dir = m.optInt("ui") + "-" + hash.substring(0, 12);
            if (dir.equals(p.getString("staged", "")) || isBad(c, dir)) return LATEST;
            JSONObject current = meta(c, p.getString("active", ""));
            if (dir.equals(p.getString("active", "")) || (current != null && current.optLong("seq") >= m.optLong("seq"))) return LATEST;
            File base = root(c);
            if (!base.isDirectory() && !base.mkdirs()) throw new IOException("패치 폴더를 만들지 못했습니다.");
            File zip = new File(base, dir + ".zip"), temp = new File(base, dir + ".tmp"), target = new File(base, dir);
            PatchFormat.remove(temp);
            try {
                channel.fetch("patch", zip);
                PatchFormat.unzip(zip, temp);
                if (!PatchFormat.webHash(temp).equals(hash)) throw new IOException("풀어 낸 화면 파일이 패치 정보와 다릅니다.");
                if (!new File(temp, "index.html").isFile()) throw new IOException("화면 패치에 index.html이 없습니다.");
                JSONObject meta = new JSONObject().put("api", m.optInt("api")).put("ui", m.optInt("ui")).put("hash", hash).put("seq", m.optLong("seq")).put("minShell", m.optInt("minShell"));
                try (FileOutputStream out = new FileOutputStream(new File(temp, "meta.json"))) { out.write(meta.toString().getBytes(StandardCharsets.UTF_8)); }
                PatchFormat.remove(target);
                if (!temp.renameTo(target)) throw new IOException("받은 화면을 제자리에 두지 못했습니다.");
            } finally {
                zip.delete();
                PatchFormat.remove(temp);
            }
            p.edit().putString("staged", dir).apply();
            prune(c);
            return STAGED;
        } catch (Exception e) {
            p.edit().putString("lastError", String.valueOf(e.getMessage())).apply();
            throw e;
        }
    }

    /** 쓰는·되돌릴·준비된 묶음만 남기고 지운다. */
    private static void prune(Context c) {
        SharedPreferences p = prefs(c);
        java.util.Set<String> keep = new java.util.HashSet<>(java.util.Arrays.asList(p.getString("active", ""), p.getString("previous", ""), p.getString("staged", "")));
        File[] dirs = root(c).listFiles();
        if (dirs != null) for (File d : dirs) if (!keep.contains(d.getName())) { if (d.isDirectory()) PatchFormat.remove(d); else d.delete(); }
    }

    /** NAS 에 올라간 새 앱(APK)을 받는다. 없거나 지금 앱보다 새 것이 아니면 null, 받았으면 그 버전. */
    static String fetchShell(Context c, File out, java.util.function.Consumer<String> onFound, java.util.function.IntConsumer onProgress) throws Exception {
        try (Channel channel = open(c)) {
            JSONObject shell = channel == null || channel.manifest.optJSONObject("files") == null ? null : channel.manifest.getJSONObject("files").optJSONObject("shell");
            if (shell == null || shell.optInt("versionCode", 0) <= BuildConfig.VERSION_CODE) return null;
            String version = shell.optString("version");
            if (!version.matches("\\d{1,5}(\\.\\d{1,5}){0,3}")) throw new IOException("버전 정보가 이상합니다.");
            if (onFound != null) onFound.accept(version);
            channel.fetch("shell", out, onProgress);
            return version;
        }
    }

    /** 메뉴에 보여 줄 화면 패치 상태. */
    static JSONObject info(Context c, boolean checking) {
        SharedPreferences p = prefs(c);
        JSONObject out = new JSONObject();
        try {
            JSONObject active = meta(c, p.getString("active", "")), staged = meta(c, p.getString("staged", ""));
            JSONObject hello = pc;
            out.put("serving", serving != null ? "patch" : "pc");
            if (active != null) out.put("activeUi", active.optInt("ui"));
            if (staged != null) out.put("stagedUi", staged.optInt("ui"));
            if (hello != null && hello.has("mobileUi")) out.put("pcUi", hello.optInt("mobileUi"));
            out.put("trial", p.getBoolean("trial", false));
            out.put("checking", checking);
            out.put("lastCheck", p.getLong("lastCheck", 0));
            if (p.contains("lastError")) out.put("error", p.getString("lastError", ""));
            if (p.contains("shellVersion")) out.put("shellVersion", p.getString("shellVersion", ""));
            // 받을 수 있는 새 앱(PC·NAS 중 더 새것)과 받는 중인지. 화면의 알림 막대·메뉴 단추가 쓴다.
            out.put("app", AppUpdate.info(c));
            out.put("appVersionCode", BuildConfig.VERSION_CODE);
            out.put("canPatch", !BuildConfig.PATCH_KEY.isEmpty());
        } catch (Exception ignored) {}
        return out;
    }

    private static String line(InputStream in, int max) throws IOException {
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        for (int ch; (ch = in.read()) >= 0 && ch != '\n'; ) { if (b.size() >= max) throw new IOException("응답 줄이 너무 깁니다."); b.write(ch); }
        return b.toString("UTF-8").trim();
    }
}
