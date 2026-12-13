// File esportato da MacroDroid, parola per parola: è testo, non JSON importato, perché i GUID delle macro sono interi
// a 64 bit (−710005610081070100…109) che JavaScript non sa tenere esatti. Importandolo come JSON i dieci valori
// diventavano tutti −710005610081070100 e nei due file scaricati restava un solo GUID ripetuto
// (T2, audit del 12 dic di Codex). Da aggiornare incollando qui il nuovo export, senza cambiare altro.
/* eslint-disable */
export default String.raw`
{
 "macro": {
  "disabledTimestamp": 0,
  "exportedActionBlocks": [],
  "forceEvenIfNotEnabledTimestamp": 0,
  "isActionBlock": false,
  "isBeingImported": false,
  "isClonedInstance": false,
  "isExtra": false,
  "isFavourite": false,
  "lastEditedTimestamp": 1796282450465,
  "localVariables": [
   {
    "dictionary": {
     "entries": [],
     "isArray": false,
     "variableType": 4,
     "type": "Dictionary"
    },
    "description": "",
    "isActionBlockWorkingVar": false,
    "isLocalVar": true,
    "isSecure": false,
    "m_booleanValue": false,
    "m_decimalValue": 0.0,
    "m_intValue": 0,
    "m_name": "indirizzo",
    "m_stringValue": "https://ledgy.example.invalid/api/in/INSERISCI_TOKEN",
    "m_type": 2,
    "supportsInput": false,
    "supportsOutput": false
   }
  ],
  "m_GUID": -710005610081070101,
  "m_category": "Ledgy",
  "m_constraintList": [],
  "m_description": "Inserisci l’indirizzo privato di questo dispositivo nella variabile locale indirizzo. Riprova i pagamenti sul ritorno della rete, periodicamente e dopo ogni notifica.",
  "m_descriptionOpen": false,
  "m_enabled": true,
  "m_excludeLog": false,
  "m_headingColor": 0,
  "m_isOrCondition": false,
  "m_name": "Ledgy • Invia coda MD2",
  "m_triggerList": [
   {
    "m_SIGUID": -710005610081070104,
    "m_classType": "DataOnOffTrigger",
    "m_constraintList": [],
    "m_isDisabled": false,
    "m_isOrCondition": false,
    "m_dataAvailable": true
   },
   {
    "m_SIGUID": -710005610081070105,
    "m_classType": "RegularIntervalTrigger",
    "m_constraintList": [],
    "m_isDisabled": false,
    "m_isOrCondition": false,
    "disableLogging": true,
    "m_ignoreReferenceStartTime": true,
    "m_minutes": 0,
    "m_seconds": 900,
    "m_startHour": 0,
    "m_startMinute": 0,
    "m_useAlarm": false
   }
  ],
  "m_actionList": [
   {
    "m_SIGUID": -710005610081070103,
    "m_classType": "JavaAction",
    "m_constraintList": [],
    "m_isDisabled": false,
    "m_isOrCondition": false,
    "disableLogging": true,
    "scriptText": "// The directory is private to MacroDroid. Only complete, checksum-verified records are sent.\nbyte[] record(java.io.File file) {\n    java.io.FileInputStream source = new java.io.FileInputStream(file);\n    java.io.DataInputStream in = new java.io.DataInputStream(source);\n    try {\n        int size = in.readInt();\n        if (size <= 0 || ((long) size) + 36L != file.length()) return null;\n        byte[] bytes = new byte[size];\n        byte[] checksum = new byte[32];\n        in.readFully(bytes);\n        in.readFully(checksum);\n        if (!java.security.MessageDigest.isEqual(checksum, java.security.MessageDigest.getInstance(\"SHA-256\").digest(bytes))) return null;\n        if (file.getName().endsWith(\".part\")) source.getFD().sync();\n        return bytes;\n    } finally { in.close(); }\n}\nboolean acknowledged(String text) {\n    try {\n        // MacroDroid also loads a class named org. Resolve the Android JSON type explicitly.\n        Class jsonType = java.lang.Class.forName(\"org.json.JSONObject\");\n        Object reply = jsonType.getConstructor(new Class[] { String.class }).newInstance(new Object[] { text });\n        Object id = reply.opt(\"capture_id\");\n        if (!(id instanceof String) || !((String)id).startsWith(\"cap_\") || ((String)id).length() <= 4) return false;\n        if (reply.has(\"in_flight\") && (reply.opt(\"in_flight\") instanceof String || reply.optBoolean(\"in_flight\", true))) return false;\n        Object status = reply.opt(\"status\");\n        if (\"created\".equals(status) || \"review\".equals(status)) {\n            Object tx = reply.opt(\"transaction_id\");\n            return tx instanceof String && ((String)tx).length() > 0;\n        }\n        return \"duplicate\".equals(status) || \"unrecognized\".equals(status) || \"ignored\".equals(status);\n    } catch (Exception e) { return false; }\n}\nvoid deliver(java.io.File root, java.net.URL url) {\n    java.util.HashSet seen = new java.util.HashSet();\n    java.util.HashSet tried = new java.util.HashSet();\n    java.util.TreeSet urgent = new java.util.TreeSet();\n    boolean firstScan = true;\n    int consecutiveNew = 0;\n    while (true) {\n        java.io.File[] files = root.listFiles();\n        if (files == null) return;\n        java.util.TreeMap entries = new java.util.TreeMap();\n        for (int i = 0; i < files.length; i++) {\n            java.io.File found = files[i];\n            String filename = found.getName();\n            boolean ready = filename.endsWith(\".md2\");\n            if ((!ready && !filename.endsWith(\".part\")) || !found.isFile()) continue;\n            String id = filename.substring(0, filename.length() - (ready ? 4 : 5));\n            if (ready || !entries.containsKey(id)) entries.put(id, found);\n        }\n        if (entries.isEmpty()) return;\n        if (firstScan) {\n            // The active notification takes precedence over an existing offline backlog.\n            urgent.add(entries.lastKey());\n            firstScan = false;\n        } else {\n            java.util.Iterator arrived = entries.keySet().iterator();\n            while (arrived.hasNext()) {\n                Object id = arrived.next();\n                if (!seen.contains(id)) urgent.add(id);\n            }\n        }\n        seen.addAll(entries.keySet());\n        urgent.retainAll(entries.keySet());\n        urgent.removeAll(tried);\n        String next = null;\n        if (urgent.size() > 0 && consecutiveNew < 4) {\n            next = (String) urgent.last();\n            consecutiveNew++;\n        } else {\n            java.util.Iterator oldest = entries.keySet().iterator();\n            while (oldest.hasNext()) {\n                String id = (String) oldest.next();\n                if (!tried.contains(id)) { next = id; break; }\n            }\n            consecutiveNew = 0;\n        }\n        if (next == null) return;\n        tried.add(next);\n        urgent.remove(next);\n        java.io.File entry = (java.io.File) entries.get(next);\n        String name = entry.getName();\n        byte[] bytes;\n        try { bytes = record(entry); }\n        catch (java.io.IOException incomplete) { continue; }\n        if (bytes == null) continue;\n        if (name.endsWith(\".part\")) {\n            java.io.File published = new java.io.File(root, next + \".md2\");\n            // The writer may already have renamed the exact inode we validated.\n            if (!entry.renameTo(published) && !published.isFile()) continue;\n            entry = published;\n        }\n        java.net.HttpURLConnection http = null;\n        try {\n            http = (java.net.HttpURLConnection) url.openConnection();\n            http.setInstanceFollowRedirects(false);\n            http.setConnectTimeout(8000);\n            http.setReadTimeout(12000);\n            http.setRequestMethod(\"POST\");\n            http.setRequestProperty(\"Content-Type\", \"text/plain; charset=utf-8\");\n            http.setRequestProperty(\"Accept\", \"application/json\");\n            http.setDoOutput(true);\n            http.setFixedLengthStreamingMode(bytes.length);\n            java.io.OutputStream out = http.getOutputStream();\n            try { out.write(bytes); } finally { out.close(); }\n            int code = http.getResponseCode();\n            if (code == 400 || code == 413 || code == 422) continue;\n            if (code == 202) continue;\n            if (code != 200) return;\n            String type = http.getContentType();\n            if (type == null || !type.toLowerCase(java.util.Locale.US).startsWith(\"application/json\")) return;\n            java.io.InputStream in = http.getInputStream();\n            java.io.ByteArrayOutputStream answer = new java.io.ByteArrayOutputStream();\n            try {\n                byte[] chunk = new byte[1024];\n                int count;\n                while ((count = in.read(chunk)) != -1 && answer.size() + count <= 65536) answer.write(chunk, 0, count);\n                if (count != -1) continue;\n            } finally { in.close(); }\n            if (acknowledged(answer.toString(\"UTF-8\"))) entry.delete();\n        } catch (java.io.IOException noNetwork) { return; }\n        finally { if (http != null) http.disconnect(); }\n    }\n}\nboolean deliverIfIdle(java.io.File root, java.io.File wake, java.net.URL url) {\n    // A second channel to the same inode can release another POSIX lock on close.\n    // Claim this process before opening a channel. Other processes still use the file lock.\n    String key = (\"ledgy.macrodroid.spool.v1.\" + root.getAbsolutePath()).intern();\n    synchronized (key) {\n        if (\"active\".equals(java.lang.System.getProperty(key))) return false;\n        java.lang.System.setProperty(key, \"active\");\n    }\n    try {\n        java.io.RandomAccessFile gate = new java.io.RandomAccessFile(new java.io.File(root, \".invio.lock\"), \"rw\");\n        java.nio.channels.FileLock lock = null;\n        try {\n            try { lock = gate.getChannel().tryLock(); }\n            catch (java.nio.channels.OverlappingFileLockException busy) { return false; }\n            if (lock == null || !wake.delete()) return false;\n            deliver(root, url);\n        } finally {\n            try { if (lock != null) lock.release(); } finally { gate.close(); }\n        }\n    } finally {\n        synchronized (key) { java.lang.System.clearProperty(key); }\n    }\n    return true;\n}\nString endpoint = magicText.evaluateString(\"{lv=indirizzo}\");\njava.net.URL url = new java.net.URL(endpoint.trim());\nif (url.getHost().endsWith(\".invalid\")) return;\njava.io.File root = new java.io.File(appContext.getFilesDir(), \"ledgy-md2-spool-v1\");\nif (!root.isDirectory()) return;\njava.io.File wake = new java.io.File(root, \".invio.richiesto\");\nwake.createNewFile();\n// A contender always leaves a wake before attempting the lock. Check after releasing\n// both locks, so a notification arriving after the last scan cannot miss this turn.\nwhile (deliverIfIdle(root, wake, url) && wake.isFile()) {}",
    "blockNextAction": true,
    "runInBackgroundThread": true
   }
  ]
 },
 "macroExportVersion": 1
}
`;
