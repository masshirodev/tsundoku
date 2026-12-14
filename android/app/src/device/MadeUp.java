package eu.kanade.tachiyomi.extension.en.madeup;

import android.os.Handler;
import android.os.Looper;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import eu.kanade.tachiyomi.source.Source;
import eu.kanade.tachiyomi.source.SourceFactory;
import eu.kanade.tachiyomi.source.model.FilterList;
import eu.kanade.tachiyomi.source.model.MangasPage;
import eu.kanade.tachiyomi.source.model.Page;
import eu.kanade.tachiyomi.source.model.SChapter;
import eu.kanade.tachiyomi.source.model.SManga;
import eu.kanade.tachiyomi.source.online.HttpSource;
import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import okhttp3.HttpUrl;
import okhttp3.Request;
import okhttp3.Response;
import rx.Observable;

/** Four made-up sources over one made-up site (README.md). Java, so it builds with the JDK and the SDK alone. */
public class MadeUp implements SourceFactory {
	static final String SITE = "http://127.0.0.1:8791";

	@Override
	public List<Source> createSources() {
		return Arrays.asList(new Plain("Made Up", "/plain"), new Plain("Made Up Check", "/checked"), new InWebView(), new Jar());
	}

	/** Every page of the site is lines of `address|words`. */
	static class Plain extends HttpSource {
		private final String name;
		private final String under;

		Plain(String name, String under) {
			this.name = name;
			this.under = under;
		}

		@Override
		public String getName() {
			return name;
		}

		@Override
		public String getLang() {
			return "en";
		}

		@Override
		public boolean getSupportsLatest() {
			return false;
		}

		@Override
		public String getBaseUrl() {
			return SITE + under;
		}

		private Request ask(String path) {
			return new Request.Builder().url(getBaseUrl() + path).headers(getHeaders()).build();
		}

		static List<String[]> lines(Response response) {
			try (Response r = response) {
				return split(r.body().string());
			} catch (IOException e) {
				throw new RuntimeException(e);
			}
		}

		static List<String[]> split(String text) {
			List<String[]> out = new ArrayList<>();
			for (String line : text.split("\n")) if (line.contains("|")) out.add(line.trim().split("\\|", 2));
			return out;
		}

		static MangasPage listed(List<String[]> lines) {
			List<SManga> out = new ArrayList<>();
			for (String[] l : lines) {
				SManga m = SManga.Companion.create();
				m.setUrl(l[0]);
				m.setTitle(l[1]);
				out.add(m);
			}
			return new MangasPage(out, false);
		}

		@Override
		protected Request popularMangaRequest(int page) {
			return ask("/list");
		}

		@Override
		protected MangasPage popularMangaParse(Response response) {
			return listed(lines(response));
		}

		@Override
		protected Request searchMangaRequest(int page, String query, FilterList filters) {
			return ask("/list");
		}

		@Override
		protected MangasPage searchMangaParse(Response response) {
			return listed(lines(response));
		}

		@Override
		protected SManga mangaDetailsParse(Response response) {
			response.close();
			SManga m = SManga.Companion.create();
			m.setTitle("Lantern Bay");
			m.setStatus(1);
			m.setInitialized(true);
			return m;
		}

		@Override
		protected List<SChapter> chapterListParse(Response response) {
			List<SChapter> out = new ArrayList<>();
			for (String[] l : lines(response)) {
				SChapter c = SChapter.Companion.create();
				c.setUrl(l[0]);
				c.setName(l[1]);
				out.add(c);
			}
			return out;
		}

		@Override
		protected List<Page> pageListParse(Response response) {
			List<Page> out = new ArrayList<>();
			// An address with a fragment is one the engine hands out through its own
			// proxy, so it is fetched by this source's client. As it is, it would go out
			// to the internet or nowhere, and this site is on a loopback address.
			// Behind the check the address is as it is: the engine's proxy is then what
			// a host whose check was passed gets, and the clearance with it.
			String mark = under.equals("/checked") ? "" : "#page";
			for (String[] l : lines(response)) out.add(new Page(out.size(), "", getBaseUrl() + l[0] + mark, null));
			return out;
		}

		@Override
		protected String imageUrlParse(Response response) {
			throw new UnsupportedOperationException();
		}
	}

	/** Its list comes from a page's own script, run in a WebView it makes. The rest is the plain site's. */
	static class InWebView extends Plain {
		InWebView() {
			this("Made Up WebView");
		}

		InWebView(String name) {
			super(name, "/plain");
		}

		@Override
		public Observable<MangasPage> fetchPopularManga(int page) {
			return Observable.fromCallable(() -> listed(split(scriptSays(SITE + "/script"))));
		}

		static String scriptSays(String url) throws Exception {
			CountDownLatch done = new CountDownLatch(1);
			String[] said = {""};
			WebView[] made = {null};
			Handler main = new Handler(Looper.getMainLooper());
			main.post(() -> {
				WebView web = new WebView(MadeUpApp.get());
				made[0] = web;
				web.getSettings().setJavaScriptEnabled(true);
				web.setWebViewClient(new WebViewClient());
				web.addJavascriptInterface(new Object() {
					@JavascriptInterface
					public void say(String text) {
						said[0] = text;
						done.countDown();
					}
				}, "madeUp");
				web.loadUrl(url);
			});
			boolean heard = done.await(20, TimeUnit.SECONDS);
			main.post(() -> {
				if (made[0] != null) made[0].destroy();
			});
			if (!heard) throw new IOException("the page's script said nothing in 20 s");
			return said[0];
		}
	}

	/**
	 * What an extension can find of the app's cookies, said as titles, names
	 * alone: what the site is sent by a WebView of the extension's own, what
	 * {@code CookieManager} holds for the site, and which of the app's cookie
	 * files can be opened. The last line is whether OkHttp's list of public
	 * suffixes can be read in the process an extension runs in.
	 */
	static class Jar extends InWebView {
		Jar() {
			super("Made Up Jar");
		}

		@Override
		public Observable<MangasPage> fetchPopularManga(int page) {
			return Observable.fromCallable(() -> {
				List<String[]> found = new ArrayList<>();
				found.add(title(1, "WebView sent: " + scriptSays(SITE + "/jar")));
				found.add(title(2, "CookieManager has: " + names(CookieManager.getInstance().getCookie(SITE))));
				int at = 3;
				for (String folder : new String[] {"app_webview", "app_webview_engine"})
					found.add(title(at++, "File " + folder + ": " + file(new File(MadeUpApp.get().getDataDir(), folder + "/Default/Cookies"))));
				found.add(title(at, "Suffixes: " + suffixes()));
				return listed(found);
			});
		}

		private static String[] title(int at, String words) {
			return new String[] {"/s/" + at, words};
		}

		private static String names(String header) {
			if (header == null || header.isEmpty()) return "nothing";
			List<String> out = new ArrayList<>();
			for (String pair : header.split(";")) out.add(pair.trim().split("=", 2)[0]);
			return String.join(" ", out);
		}

		/** A name is plain in the file; the value is never looked at. */
		private static String file(File at) {
			try {
				String all = new String(Files.readAllBytes(at.toPath()), StandardCharsets.ISO_8859_1);
				return "opened, " + (all.contains("tsundoku_") ? "a computer's sign-in in it" : "no sign-in in it");
			} catch (IOException e) {
				return e.getClass().getSimpleName();
			}
		}

		private static String suffixes() {
			try {
				return String.valueOf(HttpUrl.parse("https://a.b.example.co.uk/").topPrivateDomain());
			} catch (RuntimeException e) {
				return e.getClass().getSimpleName();
			}
		}
	}

	/** The app's Application, as extensions look it up (Injekt); by name, so nothing of Injekt's is needed to build. */
	static class MadeUpApp {
		static android.app.Application get() {
			try {
				return (android.app.Application)
						Class.forName("android.app.ActivityThread").getMethod("currentApplication").invoke(null);
			} catch (ReflectiveOperationException e) {
				throw new IllegalStateException(e);
			}
		}
	}
}
