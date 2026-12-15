package mt.cn.cbet.bestcf;

import android.app.Activity;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import java.net.InetSocketAddress;
import java.net.Socket;

public class MainActivity extends Activity {
    private static final String TAG = "BestCF";
    private static final int PORT = 25880;

    static {
        System.loadLibrary("bestcf");
    }

    private static native boolean startServer(int port);

    private WebView webView;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        webView = new WebView(this);
        setContentView(webView);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        webView.setWebViewClient(new WebViewClient());

        startServer(PORT);
        waitForServerAndLoad();
    }

    private void waitForServerAndLoad() {
        new Thread(() -> {
            boolean ready = false;
            for (int i = 0; i < 50; i++) {
                if (portOpen()) {
                    ready = true;
                    break;
                }
                try { Thread.sleep(100); } catch (InterruptedException ignored) {}
            }
            boolean finalReady = ready;
            runOnUiThread(() -> {
                if (finalReady) {
                    webView.loadUrl("http://127.0.0.1:" + PORT + "/");
                } else {
                    Toast.makeText(this, "本地服务启动超时", Toast.LENGTH_LONG).show();
                }
            });
        }).start();
    }

    private boolean portOpen() {
        try (Socket socket = new Socket()) {
            socket.connect(new InetSocketAddress("127.0.0.1", PORT), 200);
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }
}
