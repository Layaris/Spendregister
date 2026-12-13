// File esportato da MacroDroid, parola per parola: è testo, non JSON importato, perché i GUID delle macro sono interi
// a 64 bit (−710005610081070100…109) che JavaScript non sa tenere esatti. Importandolo come JSON i dieci valori
// diventavano tutti −710005610081070100 e nei due file scaricati restava un solo GUID ripetuto
// (T2, audit del 12 dic di Codex). Da aggiornare incollando qui il nuovo export, senza cambiare altro.
/* eslint-disable */
export default String.raw`
{
 "macro": {
  "disabledTimestamp": 0,
  "exportedActionBlocks": [
   {
    "isInputExpanded": true,
    "isLocalExpanded": false,
    "isOutputExpanded": false,
    "isTestMode": false,
    "disabledTimestamp": 0,
    "exportedActionBlocks": [],
    "forceEvenIfNotEnabledTimestamp": 0,
    "isActionBlock": true,
    "isExtra": false,
    "isFavourite": false,
    "lastEditedTimestamp": 1682612672938,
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
      "m_name": "pacchetto",
      "m_stringValue": "",
      "m_type": 2,
      "supportsInput": true,
      "supportsOutput": false
     },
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
      "m_name": "titolo",
      "m_stringValue": "",
      "m_type": 2,
      "supportsInput": true,
      "supportsOutput": false
     },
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
      "m_name": "testo",
      "m_stringValue": "",
      "m_type": 2,
      "supportsInput": true,
      "supportsOutput": false
     },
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
      "m_name": "istante",
      "m_stringValue": "",
      "m_type": 2,
      "supportsInput": true,
      "supportsOutput": false
     }
    ],
    "localVarsAlphabetical": true,
    "m_GUID": -710005610081070100,
    "m_actionList": [
     {
      "m_SIGUID": -710005610081070107,
      "m_classType": "JavaAction",
      "m_constraintList": [],
      "m_isDisabled": false,
      "m_isOrCondition": false,
      "disableLogging": true,
      "scriptText": "void warnStorage(Object context) {\n    String message = \"Salvataggio locale non confermato. Controlla lo spazio libero e il movimento in Ledgy.\";\n    java.util.logging.Logger.getLogger(\"LedgyMD2\").warning(message);\n    try {\n        java.lang.Class.forName(\"android.app.NotificationManager\");\n        Object manager = context.getSystemService(\"notification\");\n        if (manager == null) return;\n        Object builder;\n        if (android.os.Build.VERSION.SDK_INT >= 26) {\n            String channelId = \"ledgy_md2_archivio\";\n            manager.createNotificationChannel(new android.app.NotificationChannel(channelId, \"Ledgy · Archivio locale\", 3));\n            builder = new android.app.Notification.Builder(context, channelId);\n        } else {\n            builder = new android.app.Notification.Builder(context);\n        }\n        builder.setSmallIcon(android.R.drawable.stat_notify_error);\n        builder.setContentTitle(\"Ledgy · Controlla il pagamento\");\n        builder.setContentText(message);\n        builder.setStyle(new android.app.Notification.BigTextStyle().bigText(message));\n        builder.setOnlyAlertOnce(true);\n        builder.setAutoCancel(true);\n        manager.notify(1279607879, builder.build());\n    } catch (Throwable unavailable) {}\n}\nString pkg = magicText.evaluateString(\"{lv=pacchetto}\");\nString title = magicText.evaluateString(\"{lv=titolo}\");\nString body = magicText.evaluateString(\"{lv=testo}\");\nString triggerMillis = magicText.evaluateString(\"{lv=istante}\");\nif (pkg == null || pkg.trim().length() == 0) return;\npkg = pkg.trim();\nif (!pkg.matches(\"[A-Za-z][A-Za-z0-9_]*(\\\\.[A-Za-z0-9_]+)*\")) return;\nif (title == null) title = \"\";\ntitle = title.replace(\"\\r\\n\", \" \").replace('\\r', ' ').replace('\\n', ' ').trim();\nif (body == null) body = \"\";\n// Una notifica con l'importo solo nel titolo e il corpo vuoto e comunque un pagamento: si scarta solo se non c'e nulla.\nif (title.length() == 0 && body.trim().length() == 0) return;\nlong time = java.lang.System.currentTimeMillis();\ntry { long supplied = Long.parseLong(triggerMillis.trim()); if (supplied > 0) time = supplied; }\ncatch (Exception missingTriggerTime) {}\njava.text.SimpleDateFormat iso = new java.text.SimpleDateFormat(\"yyyy-MM-dd'T'HH:mm:ss.SSSZ\", java.util.Locale.US);\niso.setTimeZone(java.util.TimeZone.getDefault());\nString localTime = iso.format(new java.util.Date(time));\nString posted = localTime.substring(0, localTime.length() - 2) + \":\" + localTime.substring(localTime.length() - 2);\ntry {\n    java.io.File root = new java.io.File(appContext.getFilesDir(), \"ledgy-md2-spool-v1\");\n    if (!root.isDirectory() && !root.mkdirs() && !root.isDirectory()) throw new java.io.IOException(\"Ledgy: coda privata non disponibile\");\n    String ref = java.util.UUID.randomUUID().toString();\n    String name = Long.toString(time) + \"-\" + ref;\n    java.io.File part = new java.io.File(root, name + \".part\");\n    java.io.File ready = new java.io.File(root, name + \".md2\");\n    if (!part.createNewFile()) throw new java.io.IOException(\"Ledgy: identificativo gia presente\");\n    byte[] data = (\"ledgy-md2\\n\" + pkg + \"\\n\" + title + \"\\n\" + ref + \"\\n\" + posted + \"\\n\" + body).getBytes(\"UTF-8\");\n    byte[] sum = java.security.MessageDigest.getInstance(\"SHA-256\").digest(data);\n    java.io.FileOutputStream stream = new java.io.FileOutputStream(part);\n    try {\n        java.io.DataOutputStream output = new java.io.DataOutputStream(stream);\n        output.writeInt(data.length);\n        output.write(data);\n        output.write(sum);\n        output.flush();\n        stream.getFD().sync();\n    } finally { stream.close(); }\n    // If the consumer already promoted this complete file, the payment is in its care.\n    if (!part.renameTo(ready) && part.exists()) throw new java.io.IOException(\"Ledgy: file in attesa di completamento\");\n} catch (java.lang.Exception writeFailure) {\n    warnStorage(appContext);\n    throw new java.io.IOException(\"Ledgy MD2: salvataggio locale non confermato\");\n}",
      "blockNextAction": true,
      "runInBackgroundThread": true
     }
    ],
    "m_category": "Ledgy",
    "m_constraintList": [],
    "m_description": "Crea una voce privata e durevole per questa sola invocazione.",
    "m_descriptionOpen": false,
    "m_enabled": false,
    "m_excludeLog": false,
    "m_headingColor": 0,
    "m_isOrCondition": false,
    "m_name": "Ledgy · Conserva una notifica MD2",
    "m_triggerList": []
   }
  ],
  "forceEvenIfNotEnabledTimestamp": 0,
  "isActionBlock": false,
  "isBeingImported": false,
  "isClonedInstance": false,
  "isExtra": false,
  "isFavourite": false,
  "lastEditedTimestamp": 1796282450465,
  "localVariables": [],
  "m_GUID": -710005610081070102,
  "m_category": "Ledgy",
  "m_constraintList": [],
  "m_description": "Scegli le tue app nel trigger. Ogni notifica viene salvata nella memoria privata di MacroDroid prima dell’invio e mantiene il suo pacchetto, orario e riferimento anche senza rete.",
  "m_descriptionOpen": false,
  "m_enabled": true,
  "m_excludeLog": false,
  "m_headingColor": 0,
  "m_isOrCondition": false,
  "m_name": "Ledgy • Salva spese MD2",
  "m_triggerList": [
   {
    "enableRegex": false,
    "ignoreCase": true,
    "m_applicationNameList": [
     "Revolut",
     "Wise",
     "Jago",
     "SeaBank",
     "BCA",
     "Grab",
     "Gojek",
     "Google Wallet"
    ],
    "m_packageNameList": [
     "com.revolut.revolut",
     "com.transferwise.android",
     "com.jago.digitalBanking",
     "id.co.bankbkemobile.digitalbank",
     "com.bca",
     "com.grabtaxi.passenger",
     "com.gojek.app",
     "com.google.android.apps.walletnfcrel"
    ],
    "m_exactMatch": false,
    "m_excludeApps": false,
    "m_excludes": false,
    "m_ignoreOngoing": true,
    "m_option": 0,
    "m_soundOption": 0,
    "m_supressMultiples": true,
    "m_textContent": "",
    "m_SIGUID": -710005610081070106,
    "m_classType": "NotificationTrigger",
    "m_constraintList": [],
    "m_isDisabled": false,
    "m_isOrCondition": false
   }
  ],
  "m_actionList": [
   {
    "m_SIGUID": -710005610081070108,
    "m_classType": "ActionBlockAction",
    "m_constraintList": [],
    "m_isDisabled": false,
    "m_isOrCondition": false,
    "disableLogging": true,
    "actionBlockId": -710005610081070100,
    "actionBlockName": "Ledgy · Conserva una notifica MD2",
    "continueActionsWithoutWaiting": false,
    "inputDictionaryMap": {},
    "inputVarsMap": {
     "pacchetto": "{not_app_package}",
     "titolo": "{not_title}",
     "testo": "{notification}",
     "istante": "{not_timestamp}"
    },
    "outputDictionaryMap": {},
    "outputVarsMap": {}
   },
   {
    "m_SIGUID": -710005610081070109,
    "m_classType": "ForceMacroRunAction",
    "m_constraintList": [],
    "m_isDisabled": false,
    "m_isOrCondition": false,
    "disableLogging": true,
    "getByName": true,
    "isCategoryLocked": false,
    "m_GUID": -710005610081070101,
    "m_ignoreConstraints": false,
    "m_macroName": "Ledgy • Invia coda MD2",
    "m_useOffStatus": false,
    "m_waitToComplete": false
   }
  ]
 },
 "macroExportVersion": 1
}
`;
