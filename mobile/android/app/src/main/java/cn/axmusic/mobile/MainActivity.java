package cn.axmusic.mobile;

import android.annotation.SuppressLint;
import android.content.ClipData;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import androidx.appcompat.app.AppCompatActivity;
import androidx.core.view.WindowCompat;
import androidx.webkit.WebSettingsCompat;
import androidx.webkit.WebViewFeature;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.zip.GZIPInputStream;
import java.util.zip.InflaterInputStream;

import org.json.JSONObject;

/**
 * AX Music Mobile - Android 封装壳（纯单机版）
 * 直接加载 assets/www/index.html（PWA 全量内嵌），离线可启动、可播放本地音轨。
 * 通过 AXNet JS 桥提供原生 HTTP 能力：绕过 WebView CORS 限制，直接在手机端请求各音乐平台 API。
 */
public class MainActivity extends AppCompatActivity {

    private static final int REQ_FILE_CHOOSER = 9001;
    private WebView webView;
    private ValueCallback<Uri[]> filePathCallback;
    private long lastBack = 0;
    private final ExecutorService httpPool = Executors.newFixedThreadPool(6);

    /** 轻量配置桥（JS: window.AXBridge） */
    public class AXBridge {
        @android.webkit.JavascriptInterface
        public String getUrl() { return ""; }

        @android.webkit.JavascriptInterface
        public void setUrl(String url) { /* 单机版无需连接电脑服务 */ }

        @android.webkit.JavascriptInterface
        public void toast(final String msg) {
            runOnUiThread(() -> Toast.makeText(MainActivity.this, String.valueOf(msg), Toast.LENGTH_SHORT).show());
        }
    }

    /** 原生 HTTP 桥（JS: window.AXNet.http） */
    public class AXNetBridge {
        @android.webkit.JavascriptInterface
        public void http(final String id, final String optsJson) {
            httpPool.execute(() -> doHttp(id, optsJson));
        }
    }

    private void doHttp(final String id, final String optsJson) {
        String result;
        try {
            JSONObject o = new JSONObject(optsJson);
            String urlStr = o.optString("url", "");
            String method = o.optString("method", "GET").toUpperCase();
            int timeout = o.optInt("timeout", 6000);
            if (timeout < 1000) timeout = 1000;
            if (timeout > 30000) timeout = 30000;

            HttpURLConnection conn = (HttpURLConnection) new URL(urlStr).openConnection();
            conn.setRequestMethod(method);
            conn.setConnectTimeout(timeout);
            conn.setReadTimeout(timeout);
            conn.setInstanceFollowRedirects(false); // 与桌面沙箱一致：交回上层处理
            conn.setDoInput(true);
            conn.setUseCaches(false);
            JSONObject headers = o.optJSONObject("headers");
            if (headers != null) {
                Iterator<String> keys = headers.keys();
                while (keys.hasNext()) {
                    String k = keys.next();
                    String v = headers.optString(k, "");
                    if (k.equalsIgnoreCase("Content-Length")) continue;
                    conn.setRequestProperty(k, v);
                }
            }
            String body = o.optString("body", "");
            if (!body.isEmpty() && !"GET".equals(method) && !"HEAD".equals(method)) {
                conn.setDoOutput(true);
                byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
                try (OutputStream os = conn.getOutputStream()) { os.write(bytes); }
            }
            int status = conn.getResponseCode();
            JSONObject outHeaders = new JSONObject();
            for (Map.Entry<String, java.util.List<String>> e : conn.getHeaderFields().entrySet()) {
                if (e.getKey() != null && !e.getValue().isEmpty()) {
                    outHeaders.put(e.getKey().toLowerCase(), e.getValue().get(0));
                }
            }
            InputStream is = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
            byte[] raw = is == null ? new byte[0] : readAll(is);
            String enc = conn.getHeaderField("Content-Encoding");
            if (enc != null && enc.toLowerCase().contains("gzip")) {
                try (GZIPInputStream gz = new GZIPInputStream(new java.io.ByteArrayInputStream(raw))) {
                    raw = readAll(gz);
                } catch (Exception ignored) { /* 解压失败用原始内容 */ }
            } else if (enc != null && enc.toLowerCase().contains("deflate")) {
                try (InflaterInputStream inf = new InflaterInputStream(new java.io.ByteArrayInputStream(raw))) {
                    raw = readAll(inf);
                } catch (Exception ignored) { }
            }
            JSONObject res = new JSONObject();
            res.put("status", status);
            res.put("headers", outHeaders);
            res.put("body", new String(raw, StandardCharsets.UTF_8));
            result = res.toString();
            conn.disconnect();
        } catch (Exception e) {
            try {
                JSONObject err = new JSONObject();
                err.put("error", String.valueOf(e.getMessage() == null ? e.toString() : e.getMessage()));
                result = err.toString();
            } catch (Exception ignore) {
                result = "{\"error\":\"http failed\"}";
            }
        }
        final String payload = result;
        runOnUiThread(() -> {
            if (webView != null) {
                webView.evaluateJavascript(
                    "window.__AXNetDone && window.__AXNetDone(" +
                    JSONObject.quote(id) + "," + JSONObject.quote(payload) + ");", null);
            }
        });
    }

    private static byte[] readAll(InputStream is) throws Exception {
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        while ((n = is.read(buf)) != -1) bos.write(buf, 0, n);
        try { is.close(); } catch (Exception ignored) { }
        return bos.toByteArray();
    }

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        // 沉浸式状态栏：应用自身处理安全区
        Window w = getWindow();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            w.setStatusBarColor(Color.parseColor("#E8604C"));
            w.setNavigationBarColor(Color.parseColor("#FFFFFF"));
        }
        WindowCompat.setDecorFitsSystemWindows(w, true);

        // 允许本地 WebView 调试（仅便于自动化验收，不影响功能）
        WebView.setWebContentsDebuggingEnabled(true);

        webView = new WebView(this);
        setContentView(webView);

        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(true);
        s.setAllowContentAccess(true);
        s.setAllowFileAccessFromFileURLs(true);
        s.setAllowUniversalAccessFromFileURLs(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setJavaScriptCanOpenWindowsAutomatically(false);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            s.setSafeBrowsingEnabled(false);
        }
        if (WebViewFeature.isFeatureSupported(WebViewFeature.FORCE_DARK)) {
            WebSettingsCompat.setForceDark(s, WebSettingsCompat.FORCE_DARK_OFF);
        }
        s.setUserAgentString(s.getUserAgentString() + " AXMusicMobile/1.0");

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                String scheme = uri.getScheme();
                if ("file".equals(scheme) || "data".equals(scheme) || "blob".equals(scheme)) {
                    return false;
                }
                // 外部 http(s) 链接交给系统浏览器，音频资源仍由 WebView 自身加载
                if (request.isForMainFrame() && ("http".equals(scheme) || "https".equals(scheme))) {
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, uri));
                        return true;
                    } catch (Exception ignored) { }
                }
                return false;
            }
        });
        // 文件选择器：<input type=file> 必须由 WebChromeClient.onShowFileChooser 接管，
        // 否则 WebView 里点击「导入音源」毫无反应（默认实现为空）。
        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback,
                                             FileChooserParams params) {
                if (filePathCallback != null) {
                    filePathCallback.onReceiveValue(null);
                }
                filePathCallback = callback;
                Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                // 不限定 MIME：各品牌手机文件管理器对 .js 的 MIME 判定差异很大，
                // 限定 EXTRA_MIME_TYPES 会导致部分机型根本选不到文件（表现为「导入点不动」）。
                // 统一放开为 */*，扩展名校验交给页面侧（accept=".js" + JS 过滤）。
                intent.setType("*/*");
                intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                try {
                    startActivityForResult(
                            Intent.createChooser(intent, "选择音源脚本（.js）"), REQ_FILE_CHOOSER);
                } catch (Exception e) {
                    filePathCallback = null;
                    Toast.makeText(MainActivity.this, "未找到可用的文件选择器", Toast.LENGTH_SHORT).show();
                    return false;
                }
                return true;
            }
        });
        webView.setOverScrollMode(View.OVER_SCROLL_NEVER);
        webView.setBackgroundColor(Color.parseColor("#F5F6F8"));

        // 关键：必须在页面加载前注入 JS 桥，否则页面启动时检测不到 AXNet.http，单机引擎不会激活
        webView.addJavascriptInterface(new AXBridge(), "AXBridge");
        webView.addJavascriptInterface(new AXNetBridge(), "AXNative");

        webView.loadUrl("file:///android_asset/www/index.html");
    }

    /** 返回键先交给页面处理（收起播放页 / 抽屉 / 返回上一页），否则双击退出 */
    @Override
    public void onBackPressed() {
        webView.evaluateJavascript(
                "(function(){" +
                " var q=document.getElementById('queueSheet');" +
                " if(q && !q.hidden){document.getElementById('sheetClose').click();return 'handled';}" +
                " var n=document.getElementById('nowPlaying');" +
                " if(n && n.classList.contains('open')){document.getElementById('npDown').click();return 'handled';}" +
                " return 'exit';})()",
                value -> {
                    if (value != null && value.contains("handled")) return;
                    if (System.currentTimeMillis() - lastBack < 1800) {
                        super.onBackPressed();
                    } else {
                        lastBack = System.currentTimeMillis();
                        Toast.makeText(this, "再按一次退出 AX Music", Toast.LENGTH_SHORT).show();
                    }
                });
    }

    /** 文件选择器结果回传给 WebView（支持多选） */
    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == REQ_FILE_CHOOSER && filePathCallback != null) {
            Uri[] uris = null;
            if (resultCode == RESULT_OK && data != null) {
                ArrayList<Uri> list = new ArrayList<>();
                if (data.getData() != null) {
                    list.add(data.getData());
                } else if (data.getClipData() != null) {
                    ClipData clip = data.getClipData();
                    for (int i = 0; i < clip.getItemCount(); i++) {
                        Uri u = clip.getItemAt(i).getUri();
                        if (u != null) list.add(u);
                    }
                }
                if (!list.isEmpty()) uris = list.toArray(new Uri[0]);
            }
            filePathCallback.onReceiveValue(uris);
            filePathCallback = null;
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    @Override
    protected void onDestroy() {
        if (webView != null) {
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }
}
