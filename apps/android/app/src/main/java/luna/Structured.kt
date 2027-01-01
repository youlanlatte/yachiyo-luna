package luna

// Keep ja before zh so small models can condition the translation on the original.
internal const val JAPANESE_SCHEMA="""
{
  "type":"json_schema",
  "json_schema":{"name":"bilingual","strict":true,
    "schema":{"type":"object","additionalProperties":false,"required":["segments"],
      "properties":{"segments":{"type":"array","minItems":1,"maxItems":5,
        "items":{"type":"object","additionalProperties":false,"required":["ja","zh","emotion"],
          "properties":{"ja":{"type":"string"},"zh":{"type":"string"},"emotion":{"type":"string",
            "enum":["neutral","happy","sad","shy","surprise","confused","curious","think"]}}}}}}}
}
"""

// Only the local llama.cpp profile uses the restricted grammar. Keep the general API schema unchanged.
internal fun Config.replySchema():String {
    if(!smallLocalModel())return JAPANESE_SCHEMA
    val schema=org.json.JSONObject(JAPANESE_SCHEMA)
    val segments=schema.getJSONObject("json_schema").getJSONObject("schema")
        .getJSONObject("properties").getJSONObject("segments")
    segments.put("maxItems",1)
    val fields=segments.getJSONObject("items").getJSONObject("properties")
    fields.getJSONObject("ja").put("pattern","^[ぁ-んァ-ヶ][ぁ-んァ-ヶー一-龿々、。！？0-9：:・〜a-zA-Z …]{1,48}$")
    return schema.toString()
}
