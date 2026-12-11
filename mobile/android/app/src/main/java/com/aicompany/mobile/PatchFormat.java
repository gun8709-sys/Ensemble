/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

package com.aicompany.mobile;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.security.KeyFactory;
import java.security.MessageDigest;
import java.security.PublicKey;
import java.security.Signature;
import java.security.spec.X509EncodedKeySpec;
import java.util.ArrayList;
import java.util.Base64;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.regex.Pattern;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

/**
 * 화면 패치 묶음의 서명·지문·풀기. 안드로이드 기능을 쓰지 않아 PC 의 JDK 로도 시험한다 (test/workflow-ui/mobile-patch.test.mjs).
 * 묶음을 만드는 쪽은 mobile/scripts/patch-bundle.mjs 이다. 두 쪽의 식이 같아야 한다.
 */
final class PatchFormat {
    private PatchFormat() {}

    /** 화면 파일로 받는 이름. PC 의 정적 파일 규칙과 같다(폴더 없음). */
    static final Pattern NAME = Pattern.compile("[\\w][\\w.-]*");
    static final int MAX_FILES = 200;
    static final long MAX_FILE = 8L * 1024 * 1024;
    static final long MAX_TOTAL = 32L * 1024 * 1024;

    /** mobile.json 의 서명 확인. ECDSA P-256 + SHA-256, 서명은 16진수 DER, 공개키는 SPKI DER 의 base64. */
    static boolean verify(String manifest, String signatureHex, String publicKeyBase64) {
        try {
            if (publicKeyBase64 == null || publicKeyBase64.isEmpty() || signatureHex == null || signatureHex.length() % 2 != 0) return false;
            PublicKey key = KeyFactory.getInstance("EC").generatePublic(new X509EncodedKeySpec(Base64.getDecoder().decode(publicKeyBase64)));
            Signature check = Signature.getInstance("SHA256withECDSA");
            check.initVerify(key);
            check.update(manifest.getBytes(StandardCharsets.UTF_8));
            return check.verify(hex(signatureHex));
        } catch (Exception e) {
            return false;
        }
    }

    static byte[] hex(String text) {
        byte[] out = new byte[text.length() / 2];
        for (int i = 0; i < out.length; i++) out[i] = (byte) Integer.parseInt(text.substring(i * 2, i * 2 + 2), 16);
        return out;
    }

    static String hex(byte[] bytes) {
        StringBuilder b = new StringBuilder(bytes.length * 2);
        for (byte x : bytes) b.append(String.format("%02x", x));
        return b.toString();
    }

    static String sha256(byte[] bytes) throws Exception {
        return hex(MessageDigest.getInstance("SHA-256").digest(bytes));
    }

    static String sha256(File file) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        try (InputStream in = new FileInputStream(file)) {
            byte[] buf = new byte[65536];
            for (int n; (n = in.read(buf)) > 0; ) digest.update(buf, 0, n);
        }
        return hex(digest.digest());
    }

    /** 폴더 안 화면 파일 이름 (이름순). */
    static List<String> names(File dir) {
        List<String> names = new ArrayList<>();
        File[] files = dir.listFiles();
        if (files != null) for (File f : files) if (f.isFile() && NAME.matcher(f.getName()).matches()) names.add(f.getName());
        Collections.sort(names);
        return names;
    }

    /** 화면 파일 전체의 지문. 이름순으로 "이름\0파일해시\n" 을 이은 SHA-256 (patch-bundle.mjs 의 webHash 와 같다). */
    static String webHash(File dir) throws Exception {
        StringBuilder lines = new StringBuilder();
        for (String name : names(dir)) {
            if (name.equals("meta.json")) continue; // 앱이 풀어 둔 뒤 붙이는 정보 파일
            lines.append(name).append('\0').append(sha256(new File(dir, name))).append('\n');
        }
        return sha256(lines.toString().getBytes(StandardCharsets.UTF_8));
    }

    /** zip 을 dir 에 푼다. 폴더·이상한 이름·같은 이름·너무 큰 파일이 있으면 그만둔다(묶음 전체를 버린다). */
    static void unzip(File zip, File dir) throws Exception {
        if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("패치 폴더를 만들지 못했습니다.");
        HashSet<String> seen = new HashSet<>();
        long total = 0;
        try (ZipInputStream in = new ZipInputStream(new FileInputStream(zip), StandardCharsets.UTF_8)) {
            for (ZipEntry entry; (entry = in.getNextEntry()) != null; ) {
                String name = entry.getName();
                if (entry.isDirectory() || !NAME.matcher(name).matches() || name.equals("meta.json") || !seen.add(name)) throw new IOException("패치 묶음에 받을 수 없는 파일이 있습니다: " + name);
                if (seen.size() > MAX_FILES) throw new IOException("패치 묶음의 파일이 너무 많습니다.");
                ByteArrayOutputStream bytes = new ByteArrayOutputStream();
                byte[] buf = new byte[65536];
                for (int n; (n = in.read(buf)) > 0; ) {
                    bytes.write(buf, 0, n);
                    if (bytes.size() > MAX_FILE) throw new IOException("패치 묶음의 파일이 너무 큽니다: " + name);
                }
                total += bytes.size();
                if (total > MAX_TOTAL) throw new IOException("패치 묶음이 너무 큽니다.");
                try (FileOutputStream out = new FileOutputStream(new File(dir, name))) { bytes.writeTo(out); }
            }
        }
        if (seen.isEmpty()) throw new IOException("패치 묶음이 비어 있습니다.");
    }

    /** 폴더와 그 안 파일을 지운다 (패치 폴더에는 하위 폴더가 없다). */
    static void remove(File dir) {
        File[] files = dir.listFiles();
        if (files != null) for (File f : files) f.delete();
        dir.delete();
    }
}
