package com.aicompany.mobile;

import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import android.content.Context;
import android.content.SharedPreferences;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/**
 * NAS 중계를 거쳐 PC에 붙는 로컬 터널. WebView는 https://127.0.0.1:<로컬 포트>로 접속하고,
 * 이 터널은 연결마다 중계에 "ENS1 PHONE …" 인증 한 줄을 보낸 뒤 바이트를 그대로 넘긴다.
 * TLS는 PC의 모바일 서버가 끝단이고 인증서 지문 고정은 그대로라, 중계(NAS)는 내용을 읽거나 바꿀 수 없다.
 * 로컬 포트는 127.0.0.1에만 열어 다른 기기가 쓸 수 없게 한다.
 */
final class Tunnel {
    private static Tunnel current;
    private final ServerSocket server;
    private final String host, pc, device, key;
    private final int port;
    private static final SecureRandom RANDOM = new SecureRandom();
    /** 동시에 여는 중계 연결 수 상한(중계 쪽 기기별 상한보다 작게). */
    private final java.util.concurrent.Semaphore slots = new java.util.concurrent.Semaphore(16);

    private Tunnel(String host, int port, String pc, String device, String key, int preferred) throws Exception {
        this.host = host; this.port = port; this.pc = pc; this.device = device; this.key = key;
        server = bind(preferred);
        Thread t = new Thread(this::accept, "ensemble-tunnel");
        t.setDaemon(true);
        t.start();
    }

    /** 127.0.0.1 의 preferred 포트에 연다. 다른 앱이 쓰고 있으면 아무 빈 포트에 연다. */
    private static ServerSocket bind(int preferred) throws Exception {
        if (preferred > 0) {
            ServerSocket s = new ServerSocket();
            try {
                s.setReuseAddress(true);
                s.bind(new InetSocketAddress(InetAddress.getByName("127.0.0.1"), preferred), 16);
                return s;
            } catch (Exception e) {
                try { s.close(); } catch (Exception ignored) {}
            }
        }
        ServerSocket s = new ServerSocket();
        s.bind(new InetSocketAddress(InetAddress.getByName("127.0.0.1"), 0), 16);
        return s;
    }

    /**
     * 앱 화면이 쓰는 중계 터널. 로컬 포트를 지난번과 같게 연다.
     * 휴대폰 화면(웹)은 주소(포트까지)마다 저장소가 따로라, 포트가 바뀌면 받아 둔 파일·화면 설정이 비어 보인다.
     */
    static synchronized int open(Context c, String host, int port, String pc, String device, String key) throws Exception {
        SharedPreferences prefs = c.getSharedPreferences("tunnel", Context.MODE_PRIVATE);
        int preferred = prefs.getInt("port", 0);
        int local = open(host, port, pc, device, key, preferred);
        if (local != preferred) prefs.edit().putInt("port", local).apply();
        return local;
    }

    /** 같은 설정의 터널이 있으면 다시 쓰고, 없으면 새로 연다(아무 빈 포트). 로컬 포트를 돌려준다. */
    static synchronized int open(String host, int port, String pc, String device, String key) throws Exception {
        return open(host, port, pc, device, key, 0);
    }

    private static synchronized int open(String host, int port, String pc, String device, String key, int preferred) throws Exception {
        if (current != null && !current.server.isClosed() && current.host.equals(host) && current.port == port && current.pc.equals(pc) && current.device.equals(device) && current.key.equals(key)) {
            return current.server.getLocalPort();
        }
        close();
        current = new Tunnel(host, port, pc, device, key, preferred);
        return current.server.getLocalPort();
    }

    static synchronized void close() {
        if (current != null) { try { current.server.close(); } catch (Exception ignored) {} current = null; }
    }

    static String hmac(String key, String text) throws Exception {
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(key.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
        byte[] d = mac.doFinal(text.getBytes(StandardCharsets.UTF_8));
        StringBuilder b = new StringBuilder();
        for (byte x : d) b.append(String.format("%02x", x));
        return b.toString();
    }

    /** 중계에 보내는 첫 줄. 시각과 일회용 번호를 넣어 같은 줄을 다시 쓸 수 없게 한다. */
    static String hello(String pc, String device, String key, long seconds, String nonce) throws Exception {
        return "ENS1 PHONE " + pc + " " + device + " " + seconds + " " + nonce + " " + hmac(key, "phone|" + pc + "|" + device + "|" + seconds + "|" + nonce) + "\n";
    }

    /**
     * PC 켜기: 중계에 "ENS1 WAKE …"를 보내 PC에 매직 패킷을 보내 달라고 한다(PC가 켜져 있을 때 알려 둔 랜카드 주소로).
     * 돌려주는 값: OK(보냄) · ON(이미 켜짐) · WAIT(방금 보냄) · ERR NOMAC(켜기 정보 없음) · ""(거부·연결 실패).
     */
    static String wake(String lanHost, String host, int port, String pc, String device, String key) throws Exception {
        byte[] n = new byte[16];
        RANDOM.nextBytes(n);
        StringBuilder nonce = new StringBuilder();
        for (byte x : n) nonce.append(String.format("%02x", x));
        long seconds = System.currentTimeMillis() / 1000;
        String line = "ENS1 WAKE " + pc + " " + device + " " + seconds + " " + nonce + " " + hmac(key, "wake|" + pc + "|" + device + "|" + seconds + "|" + nonce) + "\n";
        try (Socket s = connectRelay(lanHost, host, port)) {
            s.setSoTimeout(8000);
            s.getOutputStream().write(line.getBytes(StandardCharsets.UTF_8));
            InputStream in = s.getInputStream();
            StringBuilder reply = new StringBuilder();
            for (int c; reply.length() < 64 && (c = in.read()) >= 0 && c != '\n'; ) reply.append((char) c);
            return reply.toString().trim();
        }
    }

    private void accept() {
        while (!server.isClosed()) {
            try {
                Socket local = server.accept();
                if (!slots.tryAcquire()) { try { local.close(); } catch (Exception ignored) {} continue; }
                Thread t = new Thread(() -> { try { bridge(local); } finally { slots.release(); } }, "ensemble-tunnel-conn");
                t.setDaemon(true);
                t.start();
            } catch (Exception e) {
                if (server.isClosed()) return;
            }
        }
    }

    /** 주소를 차례로 시도한다(IPv6가 먼저 나와도 경로가 없을 수 있음). */
    private Socket connectAny() throws Exception {
        return connectAny(host, port);
    }

    private static Socket connectAny(String host, int port) throws Exception {
        Exception last = new java.io.IOException("NAS 주소를 찾지 못했습니다.");
        for (InetAddress address : InetAddress.getAllByName(host)) {
            Socket s = new Socket();
            try { s.connect(new InetSocketAddress(address, port), 8000); return s; }
            catch (Exception e) { last = e; try { s.close(); } catch (Exception ignored) {} }
        }
        throw last;
    }

    /**
     * 로컬 터널(ServerSocket) 없이 중계 연결 하나를 바로 연다: 중계에 붙어 "ENS1 PHONE …" 줄을 보낸 소켓을 돌려준다.
     * 그 위에 TLS 를 얹으면 PC 의 모바일 서버와 바로 이야기한다. 액티비티와 상관없이(서비스에서) 쓰며,
     * 화면이 쓰는 터널(current)은 건드리지 않는다.
     */
    private static Socket connectRelay(String lanHost, String host, int port) throws Exception {
        Socket remote = null;
        if (lanHost != null && !lanHost.isEmpty() && !lanHost.equalsIgnoreCase(host)) {
            // 집 Wi-Fi 에서는 내부 주소로 먼저 (외부 주소는 공유기가 되돌려 주지 않을 수 있다). 밖에서는 닿지 않으니 짧게만 기다린다.
            Socket lan = new Socket();
            try { lan.connect(new InetSocketAddress(lanHost, port), 2000); remote = lan; }
            catch (Exception e) { try { lan.close(); } catch (Exception ignored) {} }
        }
        return remote == null ? connectAny(host, port) : remote;
    }

    static Socket dial(String lanHost, String host, int port, String pc, String device, String key) throws Exception {
        Socket remote = connectRelay(lanHost, host, port);
        try {
            remote.setTcpNoDelay(true);
            byte[] n = new byte[16];
            RANDOM.nextBytes(n);
            StringBuilder nonce = new StringBuilder();
            for (byte x : n) nonce.append(String.format("%02x", x));
            OutputStream out = remote.getOutputStream();
            out.write(hello(pc, device, key, System.currentTimeMillis() / 1000, nonce.toString()).getBytes(StandardCharsets.UTF_8));
            out.flush();
            return remote;
        } catch (Exception e) {
            try { remote.close(); } catch (Exception ignored) {}
            throw e;
        }
    }

    private void bridge(Socket local) {
        Socket remote = new Socket();
        try {
            remote = connectAny();
            remote.setTcpNoDelay(true);
            local.setTcpNoDelay(true);
            byte[] n = new byte[16];
            RANDOM.nextBytes(n);
            StringBuilder nonce = new StringBuilder();
            for (byte x : n) nonce.append(String.format("%02x", x));
            OutputStream out = remote.getOutputStream();
            out.write(hello(pc, device, key, System.currentTimeMillis() / 1000, nonce.toString()).getBytes(StandardCharsets.UTF_8));
            out.flush();
            final Socket linked = remote;
            Thread up = new Thread(() -> pump(local, linked), "ensemble-tunnel-up");
            up.setDaemon(true);
            up.start();
            pump(linked, local);
        } catch (Exception e) {
            try { local.close(); } catch (Exception ignored) {}
            try { remote.close(); } catch (Exception ignored) {}
        }
    }

    private static void pump(Socket from, Socket to) {
        byte[] buf = new byte[16384];
        try {
            InputStream in = from.getInputStream();
            OutputStream out = to.getOutputStream();
            int count;
            while ((count = in.read(buf)) > 0) { out.write(buf, 0, count); out.flush(); }
        } catch (Exception ignored) {
        } finally {
            try { to.shutdownOutput(); } catch (Exception ignored) {}
            try { from.close(); } catch (Exception ignored) {}
            try { to.close(); } catch (Exception ignored) {}
        }
    }
}
