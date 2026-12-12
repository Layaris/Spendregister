import bsh.EvalError;
import bsh.Interpreter;
import org.json.JSONArray;
import org.json.JSONObject;
import java.nio.file.*;
import java.io.File;
import java.net.*;
import java.util.*;
import java.util.concurrent.*;
import java.util.regex.*;

public final class MacroHarness {
    public static final class TestContext {
        private final File root;
        public TestContext(Path path) { root = path.toFile(); }
        public File getFilesDir() { return root; }
        public File getNoBackupFilesDir() { return root; }
        public File getCacheDir() { return new File(root, "cache"); }
        public File getExternalFilesDir(String type) { return root; }
        public TestContext getApplicationContext() { return this; }
    }
    public static final class TestMagic {
        private final JSONObject input;
        public TestMagic(JSONObject input) { this.input = input; }
        public String evaluateString(String token) {
            if (input.has(token)) return input.optString(token,"");
            Matcher m = Pattern.compile("[\\[{](?:lv=|v=)([^}\\]]+)[}\\]]").matcher(token);
            StringBuffer out = new StringBuffer();
            while (m.find()) m.appendReplacement(out, Matcher.quoteReplacement(input.optString(m.group(1),"")));
            m.appendTail(out);
            return out.toString();
        }
    }
    static {
        ProxySelector.setDefault(new ProxySelector() {
            public List<Proxy> select(URI uri) {
                if (!Arrays.asList("127.0.0.1","localhost","::1").contains(uri.getHost())) throw new IllegalArgumentException("Il laboratorio accetta solo loopback");
                return Collections.singletonList(Proxy.NO_PROXY);
            }
            public void connectFailed(URI uri, SocketAddress a, java.io.IOException e) { }
        });
    }
    public static void main(String[] args) throws Exception {
        String code = new String(Files.readAllBytes(Paths.get(args[0])), "UTF-8");
        Path root = Paths.get(args[1]);
        JSONArray cases = new JSONArray(new String(Files.readAllBytes(Paths.get(args[2])), "UTF-8"));
        int count = cases.length();
        int parallel = Math.max(1, Math.min(Integer.parseInt(args[3]), count));
        TestContext ctx = new TestContext(root);
        ExecutorService pool = Executors.newFixedThreadPool(parallel);
        CountDownLatch start = new CountDownLatch(1);
        List<Future<String>> out = new ArrayList<>();
        for (int i=0; i<count; i++) {
            JSONObject item = cases.getJSONObject(i);
            out.add(pool.submit(() -> {
                Interpreter it = new Interpreter();
                it.set("appContext",ctx);
                it.set("magicText",new TestMagic(item));
                start.await();
                try {
                    Object value = it.eval(code);
                    return String.valueOf(value);
                } catch (EvalError e) {
                    Throwable target = e instanceof bsh.TargetError ? ((bsh.TargetError) e).getTarget() : null;
                    // Solo tipo e punto d'errore. Non stampare lo script o un indirizzo eventualmente incorporato.
                    return "ERROR "+e.getClass().getSimpleName()+" riga "+e.getErrorLineNumber()+" "+(target==null?"":target.getClass().getSimpleName())+" "+e.getMessage().split(" : inline evaluation",2)[0].replaceAll("https?://[^\\s\"]+","[URL]");
                }
            }));
        }
        start.countDown();
        JSONArray result = new JSONArray();
        for (Future<String> r:out) result.put(r.get(80,TimeUnit.SECONDS));
        pool.shutdown();
        System.out.println(result);
    }
}
