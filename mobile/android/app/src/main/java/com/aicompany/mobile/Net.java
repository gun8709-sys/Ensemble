package com.aicompany.mobile;

import android.net.http.SslCertificate;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLContext;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;
import org.json.JSONObject;

/**
 * PC의 Ensemble은 자체 서명 인증서를 쓴다. 공인 인증기관 대신, 페어링 때 받은 인증서 지문(SHA-256)과
 * 정확히 같은 인증서일 때만 연결한다. 그래서 호스트 이름 확인은 지문 비교로 대신한다.
 */
final class Net {
    private Net() {}

    static final class ServerError extends IOException {
        final int status;
        ServerError(int status, String message) { super(message); this.status = status; }
    }

    static String sha256(byte[] data) {
        try {
            byte[] d = MessageDigest.getInstance("SHA-256").digest(data);
            StringBuilder b = new StringBuilder();
            for (byte x : d) b.append(String.format("%02x", x));
            return b.toString();
        } catch (Exception e) { return ""; }
    }

    static boolean matches(SslCertificate certificate, String fingerprint) {
        try {
            X509Certificate x = certificate == null ? null : certificate.getX509Certificate();
            return x != null && !fingerprint.isEmpty() && sha256(x.getEncoded()).equalsIgnoreCase(fingerprint);
        } catch (Exception e) { return false; }
    }

    /** expected가 비어 있으면(직접 입력 페어링) 받은 지문을 기록만 하고, 사용자가 PC 화면과 비교한다. */
    static final class Pinned implements X509TrustManager {
        final String expected;
        String seen = "";
        Pinned(String expected) { this.expected = expected == null ? "" : expected; }
        @Override public void checkClientTrusted(X509Certificate[] chain, String authType) throws CertificateException { throw new CertificateException("client"); }
        @Override public void checkServerTrusted(X509Certificate[] chain, String authType) throws CertificateException {
            if (chain == null || chain.length == 0) throw new CertificateException("인증서 없음");
            seen = sha256(chain[0].getEncoded());
            if (!expected.isEmpty() && !expected.equalsIgnoreCase(seen)) throw new CertificateException("PC 인증서가 페어링 때와 다릅니다.");
        }
        @Override public X509Certificate[] getAcceptedIssuers() { return new X509Certificate[0]; }
    }

    /** 호스트 이름 확인은 지문 비교로 대신한다. 한 개만 두어야 연결 풀이 같은 PC로 가는 연결을 이어 쓴다. */
    private static final javax.net.ssl.HostnameVerifier ANY_HOST = (host, session) -> true;
    private static final java.util.Map<String, javax.net.ssl.SSLSocketFactory> FACTORIES = new java.util.concurrent.ConcurrentHashMap<>();

    /** 지문이 정해진 연결은 같은 소켓 공장을 다시 쓴다. 그래야 핑·인사·중계 정보 요청이 TLS 연결 하나를 이어 쓴다. */
    private static javax.net.ssl.SSLSocketFactory factory(Pinned trust) throws Exception {
        if (trust.expected.isEmpty()) {
            // 직접 입력 페어링: 받은 지문(seen)을 이 trust 에 적어야 하므로 새로 만든다.
            SSLContext context = SSLContext.getInstance("TLS");
            context.init(null, new TrustManager[]{trust}, null);
            return context.getSocketFactory();
        }
        String key = trust.expected.toLowerCase(java.util.Locale.ROOT);
        javax.net.ssl.SSLSocketFactory known = FACTORIES.get(key);
        if (known == null) {
            SSLContext context = SSLContext.getInstance("TLS");
            context.init(null, new TrustManager[]{new Pinned(trust.expected)}, null);
            known = context.getSocketFactory();
            FACTORIES.put(key, known);
        }
        return known;
    }

    /**
     * 페어링 때 받은 지문으로 고정한 TLS 소켓 공장. HTTP 가 아닌 긴 스트림(원격 디버깅 등)을 직접 열 때 쓴다.
     * 지문이 비어 있으면(페어링이 덜 끝남) 아무 인증서나 믿게 되므로 쓰지 않는다.
     */
    static javax.net.ssl.SSLSocketFactory socketFactory(String fingerprint) throws Exception {
        if (fingerprint == null || fingerprint.isEmpty()) throw new java.io.IOException("PC 인증서 지문이 없습니다. 다시 페어링하세요.");
        return factory(new Pinned(fingerprint));
    }

    static HttpsURLConnection open(String url, Pinned trust, int timeout) throws Exception {
        HttpsURLConnection c = (HttpsURLConnection) new URL(url).openConnection();
        c.setSSLSocketFactory(factory(trust));
        c.setHostnameVerifier(ANY_HOST);
        c.setConnectTimeout(timeout);
        c.setReadTimeout(Math.max(timeout, 15000));
        return c;
    }

    static byte[] readAll(InputStream in) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[16384];
        int n;
        while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
        return out.toByteArray();
    }

    static JSONObject post(String base, String path, JSONObject body, Pinned trust, String token, int timeout) throws Exception {
        HttpsURLConnection c = open(base + path, trust, timeout);
        boolean finished = false;
        try {
            c.setRequestMethod("POST");
            c.setDoOutput(true);
            c.setRequestProperty("Content-Type", "application/json");
            c.setRequestProperty("X-Ensemble", "1");
            if (token != null && !token.isEmpty()) c.setRequestProperty("Authorization", "Bearer " + token);
            byte[] raw = body.toString().getBytes(StandardCharsets.UTF_8);
            try (OutputStream out = c.getOutputStream()) { out.write(raw); }
            int status = c.getResponseCode();
            InputStream in = status >= 400 ? c.getErrorStream() : c.getInputStream();
            String text = in == null ? "{}" : new String(readAll(in), StandardCharsets.UTF_8);
            // 끝까지 읽고 닫으면 연결이 풀로 돌아가 다음 요청이 이어 쓴다(새 TLS 연결을 맺지 않는다).
            if (in != null) in.close();
            finished = true;
            JSONObject value;
            try { value = new JSONObject(text); } catch (Exception e) { value = new JSONObject(); }
            if (status >= 400) throw new ServerError(status, value.optString("error", "요청 실패 (" + status + ")"));
            return value;
        } finally { if (!finished) c.disconnect(); }
    }
}
