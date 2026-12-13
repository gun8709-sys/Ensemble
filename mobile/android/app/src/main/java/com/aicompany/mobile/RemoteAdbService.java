package com.aicompany.mobile;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.net.nsd.NsdManager;
import android.net.nsd.NsdServiceInfo;
import android.os.Build;
import android.os.IBinder;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.NetworkInterface;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.nio.charset.StandardCharsets;
import javax.net.ssl.SSLSocket;
import org.json.JSONObject;

/**
 * 원격 디버깅 (ADB 터널, 휴대폰 쪽). PC 의 adb 가 앙상블의 휴대폰↔PC 연결(같은 Wi-Fi·Tailscale 직접, 또는 NAS 중계)을 타고
 * 휴대폰의 adbd(127.0.0.1:5555)에 붙게 한다. 앱이 뒤로 가도 살아 있도록 포그라운드 서비스로 돈다.
 *
 * 프로토콜 v1 (PC 쪽과 같아야 한다):
 *   1. 평소와 같은 길(직접 주소 먼저, 안 되면 중계)로 TLS 를 열고(인증서 지문 고정) 직접 HTTP/1.1 을 쓴다:
 *      GET /remote/adb, Authorization: Bearer, X-Ensemble: 1, Connection: Upgrade, Upgrade: ensemble-adb.
 *   2. 101 이면 계속. 401 은 페어링 문제로 멈춘다. 403(본문 off)은 PC 에서 꺼 둔 것이라 60초마다 다시 본다.
 *      그 밖·연결 실패는 1초에서 30초까지 늘려 가며 다시 연다.
 *   3. 대기: 줄 단위 ASCII. PING 에 PONG 으로 답한다. 90초 동안 PC 에서 아무것도 안 오면 끊고 다시 연다.
 *   4. OPEN 이 오면 adbd 127.0.0.1:5555 에 붙는다(3초). 붙으면 OK 를 보내고 그 뒤로 날 바이트를 양쪽으로 잇는다.
 *      못 붙으면 ERR <까닭> 을 보내고 닫는다.
 *   5. 한쪽이 닫히면 다른 쪽도 닫고, 켜져 있으면 바로 새 대기 스트림을 연다. 대기 스트림은 늘 하나다.
 *
 * 스레드: 일꾼 스레드 하나가 연결·대기를 차례로 하고(그래서 대기 스트림은 하나), adb 를 잇는 동안만 거꾸로 가는 펌프 스레드를 하나 더 쓴다.
 * 상태(state·detail)는 정적 값으로 두어 화면(Bridge.remoteAdbState)이 물어본다.
 */
public final class RemoteAdbService extends Service {
    static final String ACTION_STOP = "com.aicompany.mobile.REMOTE_ADB_STOP";
    private static final String PREFS = "remote_adb";
    private static final String CHANNEL = "remote_adb";
    private static final int NOTIFICATION_ID = 4783;
    private static final int ADB_PORT = 5555;
    private static final int IDLE_TIMEOUT_MS = 90_000;
    private static final int PC_OFF_RETRY_MS = 60_000;
    private static final int MAX_BACKOFF_MS = 30_000;

    /** off · connecting · waiting · active · pc-off · adb-off · error */
    private static volatile String state = "off";
    private static volatile String detail = "";

    private volatile boolean running;
    private Thread worker;
    /** 앱을 다시 열면 참이 되어 페어링 문제로 멈춘 일꾼을 깨운다. */
    private volatile boolean kicked;
    /** 지금 연 PC 스트림과 adbd 소켓. 끌 때 닫아 일꾼을 깨운다. */
    private volatile Socket stream, adb;
    private final Object sleeper = new Object();

    // ---- 켜기·끄기 (화면과 앱 시작이 부른다) ----

    static SharedPreferences prefs(Context c) { return c.getSharedPreferences(PREFS, Context.MODE_PRIVATE); }
    static boolean enabled(Context c) { return prefs(c).getBoolean("on", false); }

    /** 켬/끔을 저장하고 서비스를 띄우거나 내린다. 화면이 앞에 있을 때 부른다(그래야 포그라운드 서비스를 띄울 수 있다). */
    static void setEnabled(Context c, boolean on) {
        prefs(c).edit().putBoolean("on", on).apply();
        if (on) start(c);
        else c.stopService(new Intent(c, RemoteAdbService.class));
    }

    /** 앱을 다시 켰을 때 켜져 있었으면 서비스를 다시 띄운다. */
    static void restore(Context c) {
        if (enabled(c) && Store.paired(c)) start(c);
    }

    private static void start(Context c) {
        try {
            c.startForegroundService(new Intent(c, RemoteAdbService.class));
        } catch (Exception e) {
            // 안드로이드가 뒤에서 포그라운드 서비스를 띄우지 못하게 막은 경우 (앱을 다시 열면 다시 띄운다)
            set("error", "원격 디버깅을 시작하지 못했습니다: " + e.getMessage());
        }
    }

    /** 화면에 보일 상태: { on, state, detail }. */
    static JSONObject state(Context c) {
        JSONObject o = new JSONObject();
        try {
            boolean on = enabled(c);
            o.put("on", on).put("state", on ? state : "off").put("detail", on ? detail : "");
        } catch (Exception ignored) {}
        return o;
    }

    private static void set(String next, String text) {
        state = next;
        detail = text == null ? "" : text;
    }

    static String label(String s) {
        switch (s) {
            case "connecting": return "PC 에 연결하는 중";
            case "waiting": return "PC 대기 중";
            case "active": return "adb 사용 중";
            case "pc-off": return "PC 에서 꺼 둠";
            case "adb-off": return "휴대폰 adb 가 꺼져 있음";
            case "error": return "오류";
            default: return "꺼짐";
        }
    }

    // ---- 서비스 ----

    @Override public IBinder onBind(Intent intent) { return null; }

    @Override public void onCreate() {
        super.onCreate();
        // startForegroundService 로 띄워졌으면 곧바로 포그라운드로 올라야 한다. 켜자마자 끄거나(stopService 가 먼저 와서)
        // onStartCommand 를 못 받고 내려가도 "did not then call startForeground" 로 앱이 죽지 않게 여기서 먼저 올린다.
        promote();
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            prefs(this).edit().putBoolean("on", false).apply();
            stopForegroundCompat();
            stopSelf();
            return START_NOT_STICKY;
        }
        promote();
        // 다시 띄워졌는데(START_STICKY) 그사이 꺼 두었거나 페어링을 풀었으면 그만둔다.
        if (!enabled(this) || !Store.paired(this)) {
            stopForegroundCompat();
            stopSelf();
            return START_NOT_STICKY;
        }
        // 페어링 문제로 멈춰 있던 일꾼은 앱을 다시 열거나 다시 페어링하면 곧바로 다시 해 본다.
        kicked = true;
        synchronized (sleeper) { sleeper.notifyAll(); }
        if (worker == null || !worker.isAlive()) {
            running = true;
            set("connecting", "");
            worker = new Thread(this::loop, "ensemble-remote-adb");
            worker.setDaemon(true);
            worker.start();
        }
        return START_STICKY;
    }

    @Override public void onDestroy() {
        running = false;
        closeQuietly(stream);
        closeQuietly(adb);
        synchronized (sleeper) { sleeper.notifyAll(); }
        set("off", "");
        super.onDestroy();
    }

    /** 알림을 띄우고 포그라운드로 올린다. 뒤에서 막히면(안드로이드 12+ 제한) 조용히 넘긴다. */
    private void promote() {
        try {
            channel();
            Notification n = notification();
            if (Build.VERSION.SDK_INT >= 34) startForeground(NOTIFICATION_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
            else startForeground(NOTIFICATION_ID, n);
        } catch (Exception ignored) {}
    }

    private void stopForegroundCompat() {
        try { stopForeground(STOP_FOREGROUND_REMOVE); } catch (Exception ignored) {}
    }

    // ---- 알림 ----

    private void channel() {
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm == null) return;
        NotificationChannel ch = new NotificationChannel(CHANNEL, "원격 디버깅", NotificationManager.IMPORTANCE_LOW);
        ch.setDescription("PC 의 adb 가 앙상블 연결을 타고 이 휴대폰에 붙는 동안 보입니다.");
        nm.createNotificationChannel(ch);
    }

    private Notification notification() {
        PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        PendingIntent stop = PendingIntent.getService(this, 1, new Intent(this, RemoteAdbService.class).setAction(ACTION_STOP),
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification.Builder b = new Notification.Builder(this, CHANNEL).setSmallIcon(R.drawable.ic_notify)
                .setContentTitle("원격 디버깅 켜짐 · " + label(state))
                .setOngoing(true).setOnlyAlertOnce(true).setContentIntent(open)
                .addAction(new Notification.Action.Builder(null, "끄기", stop).build());
        if (!detail.isEmpty()) b.setContentText(detail);
        return b.build();
    }

    /** 상태를 바꾸고 알림을 고친다. */
    private void update(String next, String text) {
        if (!running) return;
        boolean changed = !next.equals(state) || !(text == null ? "" : text).equals(detail);
        set(next, text);
        if (!changed) return;
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm != null) {
            try { nm.notify(NOTIFICATION_ID, notification()); } catch (Exception ignored) {}
        }
    }

    // ---- 일꾼 ----

    private void loop() {
        long backoff = 1000;
        boolean adbOff = false;
        while (running) {
            update("connecting", "");
            long wait;
            Socket s = null;
            try {
                s = openStream();
                stream = s;
                backoff = 1000;
                Outcome outcome = serve(s, adbOff);
                adbOff = outcome == Outcome.ADB_OFF;
                // adb 가 끝났거나 오래 조용했으면 바로 새 대기 스트림을 연다. adbd 에 못 붙었으면 1초 쉬고 연다.
                wait = adbOff ? 1000 : 0;
            } catch (Refused e) {
                if (e.status == 401) {
                    update("error", "PC 가 이 휴대폰을 모릅니다. 다시 페어링하세요.");
                    waitForNewPairing(Store.token(this));
                    continue;
                }
                if (e.status == 403 && e.pcOff) {
                    update("pc-off", "PC 설정에서 원격 디버깅을 켜면 붙습니다.");
                    wait = PC_OFF_RETRY_MS;
                } else {
                    update("error", "PC 가 거절했습니다 (" + e.status + ")");
                    wait = backoff;
                    backoff = Math.min(MAX_BACKOFF_MS, backoff * 2);
                }
            } catch (Exception e) {
                if (!running) break;
                update("error", "PC 에 닿지 않습니다 · " + (backoff / 1000) + "초 뒤 다시");
                wait = backoff;
                backoff = Math.min(MAX_BACKOFF_MS, backoff * 2);
            } finally {
                closeQuietly(s);
                stream = null;
            }
            sleep(wait);
        }
    }

    private enum Outcome { DONE, ADB_OFF }

    /** 101 이 아닌 응답. */
    private static final class Refused extends IOException {
        final int status;
        final boolean pcOff;
        Refused(int status, boolean pcOff) { super("응답 " + status); this.status = status; this.pcOff = pcOff; }
    }

    /** PC 에 TLS 스트림을 열고 /remote/adb 로 올려 쓴다(101). 직접 주소를 먼저, 안 되면 중계. */
    private Socket openStream() throws Exception {
        String fp = Store.fingerprint(this), token = Store.token(this);
        if (fp.isEmpty() || token.isEmpty()) throw new Refused(401, false);
        javax.net.ssl.SSLSocketFactory tls = Net.socketFactory(fp);
        int port = Store.port(this);
        Exception last = new IOException("PC 주소가 없습니다.");
        for (String host : Store.hosts(this)) {
            if (host.isEmpty() || !running) continue;
            Socket raw = new Socket();
            try {
                raw.connect(new InetSocketAddress(host, port), 3000);
                return upgrade(tls, raw, host, port, host + ":" + port, token);
            } catch (Refused e) {
                throw e;
            } catch (Exception e) {
                last = e;
                closeQuietly(raw);
            }
        }
        if (Store.hasRelay(this) && running) {
            // 화면의 로컬 터널(Tunnel.current)을 거치지 않고 중계 연결을 하나 바로 연다. 액티비티가 없어도 되고 화면 연결을 건드리지 않는다.
            Socket raw = Tunnel.dial(Store.relayLanHost(this), Store.relayHost(this), Store.relayPort(this), Store.relayPc(this), Store.relayDevice(this), Store.relayKey(this));
            try {
                return upgrade(tls, raw, "127.0.0.1", port, "127.0.0.1:" + port, token);
            } catch (Exception e) {
                closeQuietly(raw);
                throw e;
            }
        }
        throw last;
    }

    /** 맺은 TCP 위에 TLS 를 얹고 올려 쓰기를 부탁한다. 101 이면 그 TLS 소켓을 돌려준다. */
    private static Socket upgrade(javax.net.ssl.SSLSocketFactory tls, Socket raw, String host, int port, String hostHeader, String token) throws Exception {
        raw.setTcpNoDelay(true);
        raw.setSoTimeout(15000);
        SSLSocket s = (SSLSocket) tls.createSocket(raw, host, port, true);
        try {
            s.startHandshake();
            OutputStream out = s.getOutputStream();
            String request = "GET /remote/adb HTTP/1.1\r\nHost: " + hostHeader + "\r\nAuthorization: Bearer " + token
                    + "\r\nX-Ensemble: 1\r\nConnection: Upgrade\r\nUpgrade: ensemble-adb\r\n\r\n";
            out.write(request.getBytes(StandardCharsets.UTF_8));
            out.flush();
            InputStream in = s.getInputStream();
            String statusLine = readLine(in, 1024);
            if (statusLine == null) throw new IOException("응답이 없습니다.");
            String[] parts = statusLine.split(" ");
            int status = parts.length > 1 ? parseInt(parts[1]) : 0;
            int length = -1;
            // 머리를 빈 줄까지 한 바이트씩 읽는다. 그 뒤 바이트(대기 줄)는 스트림에 그대로 남는다.
            for (int i = 0; i < 64; i++) {
                String header = readLine(in, 4096);
                if (header == null || header.isEmpty()) break;
                int colon = header.indexOf(':');
                if (colon > 0 && header.substring(0, colon).trim().equalsIgnoreCase("content-length")) length = parseInt(header.substring(colon + 1).trim());
            }
            if (status == 101) return s;
            boolean pcOff = false;
            if (status == 403) {
                byte[] body = new byte[Math.max(0, Math.min(length < 0 ? 256 : length, 256))];
                int got = 0;
                try {
                    for (int n; got < body.length && (n = in.read(body, got, body.length - got)) > 0; ) got += n;
                } catch (Exception ignored) {}
                pcOff = new String(body, 0, got, StandardCharsets.UTF_8).contains("off");
            }
            throw new Refused(status, pcOff);
        } catch (Exception e) {
            closeQuietly(s);
            throw e;
        }
    }

    /** 대기 단계와 adb 잇기. 끝난 까닭을 돌려준다. */
    private Outcome serve(Socket s, boolean adbOff) throws Exception {
        update(adbOff ? "adb-off" : "waiting", adbOff ? "휴대폰 개발자 옵션에서 무선 디버깅을 켜 주세요 (또는 adb tcpip 5555)." : "");
        prepareAdbd();
        s.setSoTimeout(IDLE_TIMEOUT_MS);
        InputStream in = s.getInputStream();
        OutputStream out = s.getOutputStream();
        while (running) {
            String line;
            try {
                line = readLine(in, 256);
            } catch (SocketTimeoutException e) {
                return Outcome.DONE; // 90초 동안 아무것도 오지 않았다. 다시 연다.
            }
            if (line == null) return Outcome.DONE;
            if (line.equals("PING")) {
                out.write("PONG\n".getBytes(StandardCharsets.UTF_8));
                out.flush();
            } else if (line.equals("OPEN")) {
                Socket local = connectAdbd();
                if (local == null) {
                    out.write("ERR 휴대폰 adb 가 꺼져 있음 (무선 디버깅 또는 adb tcpip 5555)\n".getBytes(StandardCharsets.UTF_8));
                    out.flush();
                    update("adb-off", "휴대폰 개발자 옵션에서 무선 디버깅을 켜 주세요 (또는 adb tcpip 5555).");
                    return Outcome.ADB_OFF;
                }
                out.write("OK\n".getBytes(StandardCharsets.UTF_8));
                out.flush();
                adb = local;
                update("active", "");
                try {
                    relay(s, local);
                } finally {
                    adb = null;
                }
                return Outcome.DONE;
            }
            // 모르는 줄은 무시한다 (새 PC 가 보내는 것일 수 있다).
        }
        return Outcome.DONE;
    }

    /** 이 휴대폰 무선 디버깅 포트로 알아 둔 것 (켤 때마다 바뀌므로 대기에 들어갈 때 미리 찾아 두고, 안 붙으면 다시 찾는다). */
    private static volatile int lastTlsPort;
    private static volatile long lastDiscoveryMs;
    private static final long REDISCOVER_MS = 5 * 60_000;
    /** 못 찾았을 때 다시 찾기까지 쉬는 시간 (사무실처럼 adb 기기가 많은 Wi-Fi 에서 OPEN 이 10초를 넘기지 않게). */
    private static final long MISS_RETRY_MS = 30_000;
    /** 한 번 찾은 이 휴대폰의 무선 디버깅 서비스 이름 ("adb-<일련번호>-…"). 다음에는 이것부터 푼다. */
    private static volatile String ownServiceName = "";

    private static boolean discoveredRecently() {
        long age = System.currentTimeMillis() - lastDiscoveryMs;
        return age < (lastTlsPort > 0 ? REDISCOVER_MS : MISS_RETRY_MS);
    }

    /** 대기에 들어갈 때 포트를 미리 찾아 둔다 (OPEN 이 오면 곧바로 답하려고). */
    private void prepareAdbd() {
        if (systemPort("service.adb.tls.port") > 0) return;
        if (discoveredRecently()) return;
        int p = discoverOwnTlsPort(2500);
        lastDiscoveryMs = System.currentTimeMillis();
        lastTlsPort = p;
    }

    /**
     * 이 휴대폰의 adbd 에 붙는다. 무선 디버깅(안드로이드 11+, 포트가 켤 때마다 바뀜)을 먼저, 없으면 adb tcpip 5555.
     * 무선 디버깅 포트는 TLS adb 라 PC 의 adb 가 이 휴대폰과 "adb pair" 로 한 번 페어링되어 있어야 한다. 못 붙으면 null.
     */
    private Socket connectAdbd() {
        int prop = systemPort("service.adb.tls.port");
        if (prop > 0) {
            Socket s = tryLocal(prop, 1000);
            if (s != null) return s;
        } else {
            int known = lastTlsPort;
            Socket s = known > 0 ? tryLocal(known, 1000) : null;
            if (s != null) return s;
            // 알아 둔 포트가 없으면 5555(루프백이라 바로 끝남)를 먼저, 방금 찾아 없었으면 다시 찾지 않는다.
            if (known <= 0) {
                s = tryLocal(ADB_PORT, 1000);
                if (s != null) return s;
                if (discoveredRecently()) return null;
            }
            int p = discoverOwnTlsPort(2500);
            lastDiscoveryMs = System.currentTimeMillis();
            lastTlsPort = p;
            if (p > 0) {
                s = tryLocal(p, 1000);
                if (s != null) return s;
            }
        }
        return tryLocal(ADB_PORT, 1000);
    }

    private static Socket tryLocal(int port, int timeoutMs) {
        Socket s = new Socket();
        try {
            s.connect(new InetSocketAddress("127.0.0.1", port), timeoutMs);
            return s;
        } catch (Exception e) {
            closeQuietly(s);
            return null;
        }
    }

    /** 시스템 속성을 읽는다 (막혀 있으면 0). */
    private static int systemPort(String key) {
        try {
            Object v = Class.forName("android.os.SystemProperties").getMethod("get", String.class).invoke(null, key);
            return Integer.parseInt(String.valueOf(v).trim());
        } catch (Exception e) {
            return 0;
        }
    }

    /**
     * 무선 디버깅은 "_adb-tls-connect._tcp" 로 자기를 알린다. 같은 Wi-Fi 의 다른 휴대폰 것도 보이므로, 풀어 낸 주소가
     * 이 휴대폰의 주소일 때만 그 포트를 쓴다 (남의 포트 번호가 이 휴대폰의 다른 앱 서버로 이어지지 않게). 못 찾으면 0.
     */
    private int discoverOwnTlsPort(long waitMs) {
        NsdManager nsd = getSystemService(NsdManager.class);
        if (nsd == null) return 0;
        List<NsdServiceInfo> seen = new ArrayList<>();
        NsdManager.DiscoveryListener listener = new NsdManager.DiscoveryListener() {
            @Override public void onStartDiscoveryFailed(String type, int code) {}
            @Override public void onStopDiscoveryFailed(String type, int code) {}
            @Override public void onDiscoveryStarted(String type) {}
            @Override public void onDiscoveryStopped(String type) {}
            @Override public void onServiceFound(NsdServiceInfo info) { synchronized (seen) { seen.add(info); } }
            @Override public void onServiceLost(NsdServiceInfo info) {}
        };
        try {
            nsd.discoverServices("_adb-tls-connect._tcp", NsdManager.PROTOCOL_DNS_SD, listener);
        } catch (Exception e) {
            return 0;
        }
        try {
            // 앱 열기(onStartCommand)나 끄기가 sleeper 를 깨워도 마감까지는 기다린다 (끄면 바로 그만).
            long end = System.currentTimeMillis() + waitMs;
            synchronized (sleeper) {
                long left;
                while (running && (left = end - System.currentTimeMillis()) > 0) {
                    try { sleeper.wait(left); } catch (InterruptedException e) { break; }
                }
            }
        } finally {
            try { nsd.stopServiceDiscovery(listener); } catch (Exception ignored) {}
        }
        List<NsdServiceInfo> list;
        synchronized (seen) { list = new ArrayList<>(seen); }
        String mine = ownServiceName;
        if (!mine.isEmpty()) {
            // 이 휴대폰 이름(접두어 adb-<일련번호>)을 맨 앞으로.
            String prefix = mine.lastIndexOf('-') > 0 ? mine.substring(0, mine.lastIndexOf('-')) : mine;
            list.sort((x, y) -> Boolean.compare(!String.valueOf(x.getServiceName()).startsWith(prefix), !String.valueOf(y.getServiceName()).startsWith(prefix)));
        }
        Set<InetAddress> own = ownAddresses();
        int tries = 0;
        for (NsdServiceInfo info : list) {
            // PC 는 OPEN 답을 10초만 기다린다. 이름 풀기는 몇 개만 한다.
            if (!running || tries++ >= 3) break;
            NsdServiceInfo r = resolve(nsd, info, 1500);
            if (r != null && r.getPort() > 0 && isOwn(r, own)) {
                ownServiceName = String.valueOf(info.getServiceName());
                return r.getPort();
            }
        }
        return 0;
    }

    private static Set<InetAddress> ownAddresses() {
        Set<InetAddress> out = new LinkedHashSet<>();
        try {
            for (NetworkInterface ni : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                for (InetAddress a : Collections.list(ni.getInetAddresses())) out.add(a);
            }
        } catch (Exception ignored) {}
        return out;
    }

    @SuppressWarnings("deprecation")
    private static boolean isOwn(NsdServiceInfo info, Set<InetAddress> own) {
        List<InetAddress> hosts = new ArrayList<>();
        if (Build.VERSION.SDK_INT >= 34) hosts.addAll(info.getHostAddresses());
        if (info.getHost() != null) hosts.add(info.getHost());
        for (InetAddress h : hosts) {
            if (h.isLoopbackAddress() || own.contains(h)) return true;
        }
        return false;
    }

    /** 하나씩 푼다. 시간을 넘기면 (API 34+) 풀기를 거둬 다음 풀기가 "이미 진행 중" 으로 막히지 않게 한다. */
    @SuppressWarnings("deprecation")
    private static NsdServiceInfo resolve(NsdManager nsd, NsdServiceInfo info, long waitMs) {
        final NsdServiceInfo[] out = { null };
        CountDownLatch done = new CountDownLatch(1);
        NsdManager.ResolveListener listener = new NsdManager.ResolveListener() {
            @Override public void onResolveFailed(NsdServiceInfo i, int code) { done.countDown(); }
            @Override public void onServiceResolved(NsdServiceInfo i) { out[0] = i; done.countDown(); }
        };
        try {
            nsd.resolveService(info, listener);
            if (!done.await(waitMs, TimeUnit.MILLISECONDS) && Build.VERSION.SDK_INT >= 34) {
                try { nsd.stopServiceResolution(listener); } catch (Exception ignored) {}
            }
        } catch (Exception ignored) {}
        return out[0];
    }

    /** PC 스트림과 adbd 를 날 바이트로 잇는다. 한쪽이 닫히면 다른 쪽도 닫는다. */
    private static void relay(Socket pc, Socket local) throws Exception {
        pc.setSoTimeout(0);
        local.setSoTimeout(0);
        local.setTcpNoDelay(true);
        Thread down = new Thread(() -> pump(local, pc), "ensemble-remote-adb-down");
        down.setDaemon(true);
        down.start();
        pump(pc, local);
        try { down.join(5000); } catch (InterruptedException ignored) {}
    }

    private static void pump(Socket from, Socket to) {
        byte[] buf = new byte[16384];
        try {
            InputStream in = from.getInputStream();
            OutputStream out = to.getOutputStream();
            for (int n; (n = in.read(buf)) > 0; ) { out.write(buf, 0, n); out.flush(); }
        } catch (Exception ignored) {
        } finally {
            closeQuietly(from);
            closeQuietly(to);
        }
    }

    /** '\n' 까지 한 줄(ASCII, 끝의 '\r' 은 뺀다). 스트림이 끝나면 null. 너무 길면 오류. */
    private static String readLine(InputStream in, int max) throws IOException {
        StringBuilder b = new StringBuilder();
        for (;;) {
            int c = in.read();
            if (c < 0) return b.length() == 0 ? null : b.toString();
            if (c == '\n') break;
            if (b.length() >= max) throw new IOException("줄이 너무 깁니다.");
            b.append((char) c);
        }
        int end = b.length();
        if (end > 0 && b.charAt(end - 1) == '\r') b.setLength(end - 1);
        return b.toString();
    }

    private static int parseInt(String text) {
        try { return Integer.parseInt(text.trim()); } catch (Exception e) { return 0; }
    }

    private void sleep(long ms) {
        if (ms <= 0 || !running) return;
        synchronized (sleeper) {
            try { sleeper.wait(ms); } catch (InterruptedException ignored) {}
        }
    }

    /** 페어링 문제로 멈춘 뒤에는 다시 페어링해 토큰이 바뀌거나 앱을 다시 열 때(onStartCommand 가 깨움)까지 기다린다. */
    private void waitForNewPairing(String token) {
        kicked = false;
        while (running && !kicked && token.equals(Store.token(this))) sleep(60_000);
    }

    private static void closeQuietly(Socket s) {
        if (s != null) { try { s.close(); } catch (Exception ignored) {} }
    }
}
