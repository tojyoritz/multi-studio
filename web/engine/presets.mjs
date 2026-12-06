export const presets = [
  {
    "id": "pika/pika-h3-flex/text-to-video",
    "name": "Pika H3 Flex",
    "type": "video",
    "provider": "pika",
    "schema": {
      "properties": {
        "prompt": {
          "type": "string",
          "maxLength": 8000,
          "minLength": 1
        },
        "duration": {
          "type": "integer",
          "maximum": 15.0,
          "minimum": 5.0,
          "default": 5
        },
        "aspect_ratio": {
          "anyOf": [
            {
              "type": "string",
              "enum": [
                "auto",
                "21:9",
                "16:9",
                "3:2",
                "4:3",
                "5:4",
                "1:1",
                "4:5",
                "3:4",
                "2:3",
                "9:16",
                "9:21"
              ]
            },
            {
              "type": "null"
            }
          ]
        },
        "resolution": {
          "type": "string",
          "enum": [
            "480p",
            "768p",
            "1080p",
            "2k",
            "4k"
          ],
          "default": "768p"
        },
        "seed": {
          "type": "integer",
          "maximum": 9.223372036854776e+18,
          "minimum": 0.0,
          "default": 0
        },
        "rewrite": {
          "type": "boolean",
          "default": true
        },
        "output_mode": {
          "type": "string",
          "enum": [
            "video",
            "audio-stems"
          ],
          "default": "video"
        },
        "channel_mode": {
          "type": "string",
          "enum": [
            "stereo",
            "mono"
          ],
          "default": "stereo"
        },
        "webhook_url": {
          "anyOf": [
            {
              "type": "string"
            },
            {
              "type": "null"
            }
          ]
        }
      },
      "additionalProperties": false,
      "type": "object",
      "required": [
        "prompt"
      ],
      "native_audio": true
    }
  },
  {
    "id": "minimax/h3/text-to-video",
    "name": "MiniMax H3",
    "type": "video",
    "provider": "pika",
    "schema": {
      "properties": {
        "prompt": {
          "type": "string",
          "maxLength": 7000,
          "minLength": 1
        },
        "duration": {
          "type": "integer",
          "maximum": 15.0,
          "minimum": 4.0,
          "default": 5
        },
        "resolution": {
          "type": "string",
          "enum": [
            "768P",
            "2K"
          ],
          "default": "2K"
        },
        "seed": {
          "anyOf": [
            {
              "type": "integer",
              "maximum": 4294967295.0,
              "minimum": -1.0
            },
            {
              "type": "null"
            }
          ]
        },
        "aigc_watermark": {
          "anyOf": [
            {
              "type": "boolean"
            },
            {
              "type": "null"
            }
          ]
        },
        "ratio": {
          "type": "string",
          "enum": [
            "21:9",
            "16:9",
            "4:3",
            "1:1",
            "3:4",
            "9:16"
          ],
          "default": "16:9"
        },
        "webhook_url": {
          "anyOf": [
            {
              "type": "string"
            },
            {
              "type": "null"
            }
          ]
        }
      },
      "additionalProperties": false,
      "type": "object",
      "required": [
        "prompt"
      ]
    }
  },
  {
    "id": "bytedance/seedance-2.5/text-to-video",
    "name": "Seedance 2.5",
    "type": "video",
    "provider": "pika",
    "schema": {
      "properties": {
        "draft": {
          "type": "boolean",
          "default": false
        },
        "prompt": {
          "type": "string",
          "maxLength": 30000
        },
        "duration": {
          "anyOf": [
            {
              "type": "integer",
              "maximum": 30.0,
              "minimum": 4.0
            },
            {
              "type": "string",
              "const": "auto"
            }
          ]
        },
        "resolution": {
          "type": "string",
          "enum": [
            "480p",
            "720p",
            "1080p"
          ],
          "default": "720p"
        },
        "generate_audio": {
          "type": "boolean",
          "default": true,
          "native_audio": true
        },
        "watermark": {
          "type": "boolean",
          "default": false
        },
        "output_format": {
          "anyOf": [
            {
              "type": "string",
              "enum": [
                "mp4",
                "mov"
              ]
            },
            {
              "type": "null"
            }
          ]
        },
        "bitrate_mode": {
          "anyOf": [
            {
              "type": "string",
              "enum": [
                "standard",
                "high"
              ]
            },
            {
              "type": "null"
            }
          ]
        },
        "ratio": {
          "anyOf": [
            {
              "type": "string",
              "enum": [
                "1:1",
                "4:3",
                "3:4",
                "16:9",
                "9:16",
                "21:9",
                "adaptive"
              ]
            },
            {
              "type": "null"
            }
          ]
        },
        "webhook_url": {
          "anyOf": [
            {
              "type": "string"
            },
            {
              "type": "null"
            }
          ]
        }
      },
      "additionalProperties": false,
      "type": "object",
      "required": [
        "prompt",
        "duration"
      ]
    }
  },
  {
    "id": "bytedance/seedream-5.0-pro/text-to-image",
    "name": "Seedream 5.0 Pro",
    "type": "image",
    "provider": "pika",
    "schema": {
      "properties": {
        "prompt": {
          "type": "string",
          "minLength": 1
        },
        "num_images": {
          "type": "integer",
          "maximum": 6.0,
          "minimum": 1.0,
          "default": 1
        },
        "seed": {
          "anyOf": [
            {
              "type": "integer",
              "maximum": 2147483647.0,
              "minimum": 0.0
            },
            {
              "type": "null"
            }
          ]
        },
        "size": {
          "anyOf": [
            {
              "type": "string",
              "enum": [
                "1K",
                "1.5K",
                "2K"
              ]
            },
            {
              "type": "null"
            }
          ]
        },
        "aspect_ratio": {
          "anyOf": [
            {
              "type": "string",
              "enum": [
                "1:1",
                "4:3",
                "3:4",
                "16:9",
                "9:16",
                "3:2",
                "2:3",
                "21:9"
              ]
            },
            {
              "type": "null"
            }
          ]
        },
        "webhook_url": {
          "anyOf": [
            {
              "type": "string"
            },
            {
              "type": "null"
            }
          ]
        }
      },
      "additionalProperties": false,
      "type": "object",
      "required": [
        "prompt"
      ]
    }
  },
  {
    "id": "google/gemini-nano-banana-2.1/text-to-image",
    "name": "Nano Banana 2.1",
    "type": "image",
    "provider": "pika",
    "schema": {
      "properties": {
        "prompt": {
          "type": "string"
        },
        "num_images": {
          "type": "integer",
          "maximum": 1.0,
          "minimum": 1.0,
          "default": 1
        },
        "aspect_ratio": {
          "type": "string",
          "enum": [
            "1:1",
            "2:3",
            "3:2",
            "3:4",
            "4:3",
            "4:5",
            "5:4",
            "9:16",
            "16:9",
            "21:9",
            "auto"
          ],
          "default": "1:1"
        },
        "output_format": {
          "type": "string",
          "enum": [
            "png",
            "jpeg",
            "webp"
          ],
          "default": "png"
        },
        "resolution": {
          "type": "string",
          "enum": [
            "1K",
            "2K",
            "4K"
          ],
          "default": "1K"
        },
        "thinking_level": {
          "type": "string",
          "enum": [
            "minimal",
            "high"
          ],
          "default": "minimal"
        },
        "webhook_url": {
          "anyOf": [
            {
              "type": "string"
            },
            {
              "type": "null"
            }
          ]
        }
      },
      "additionalProperties": false,
      "type": "object",
      "required": [
        "prompt"
      ]
    }
  },
  {
    "id": "openai/gpt-image-2.5-sunburst/text-to-image",
    "name": "GPT Image 2.5 Sunburst",
    "type": "image",
    "provider": "pika",
    "schema": {
      "properties": {
        "prompt": {
          "type": "string",
          "maxLength": 32000
        },
        "num_images": {
          "type": "integer",
          "maximum": 10.0,
          "minimum": 1.0,
          "default": 1
        },
        "aspect_ratio": {
          "type": "string",
          "enum": [
            "1:1",
            "2:3",
            "3:2",
            "3:4",
            "4:3",
            "4:5",
            "5:4",
            "9:16",
            "16:9",
            "21:9"
          ],
          "default": "1:1"
        },
        "output_format": {
          "type": "string",
          "enum": [
            "png",
            "jpeg",
            "webp"
          ],
          "default": "png"
        },
        "resolution": {
          "type": "string",
          "enum": [
            "1K",
            "2K",
            "4K"
          ],
          "default": "1K"
        },
        "background": {
          "anyOf": [
            {
              "type": "string",
              "enum": [
                "auto",
                "opaque",
                "transparent"
              ]
            },
            {
              "type": "null"
            }
          ]
        },
        "size": {
          "anyOf": [
            {
              "type": "string"
            },
            {
              "type": "null"
            }
          ]
        },
        "quality": {
          "type": "string",
          "enum": [
            "low",
            "medium",
            "high",
            "xhigh",
            "max"
          ],
          "default": "medium"
        },
        "webhook_url": {
          "anyOf": [
            {
              "type": "string"
            },
            {
              "type": "null"
            }
          ]
        }
      },
      "additionalProperties": false,
      "type": "object",
      "required": [
        "prompt"
      ]
    }
  }
];
export const videoModels = presets.filter(m => m.type === "video");
