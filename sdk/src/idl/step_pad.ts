/**
 * Program IDL in camelCase format in order to be used in JS/TS.
 *
 * Note that this is only a type helper and is not the actual IDL. The original
 * IDL can be found at `target/idl/step_pad.json`.
 */
export type StepPad = {
  "address": "9Luz8bdRhSFbzc2e7uA74FEzM5PXVTKVJb36ovQTUNKE",
  "metadata": {
    "name": "stepPad",
    "version": "0.1.0",
    "spec": "0.1.0",
    "description": "Refund Pad: a memecoin launchpad where un-bonded launches refund their buyers"
  },
  "instructions": [
    {
      "name": "buy",
      "docs": [
        "Buy at the current price. `sol_in` is the most the buyer will spend;",
        "the buy that takes the last token is charged only what it costs."
      ],
      "discriminator": [
        102,
        6,
        61,
        18,
        1,
        218,
        235,
        234
      ],
      "accounts": [
        {
          "name": "buyer",
          "writable": true,
          "signer": true
        },
        {
          "name": "config"
        },
        {
          "name": "launch",
          "writable": true
        },
        {
          "name": "escrow",
          "writable": true
        },
        {
          "name": "position",
          "writable": true
        },
        {
          "name": "systemProgram"
        }
      ],
      "args": [
        {
          "name": "solIn",
          "type": "u64"
        },
        {
          "name": "minTokensOut",
          "type": "u64"
        }
      ]
    },
    {
      "name": "claimTokens",
      "docs": [
        "Deliver a buyer's tokens after migration, plus everything they paid",
        "above the clearing price. Anyone can pay to trigger it; tokens and SOL",
        "always go to the position owner."
      ],
      "discriminator": [
        108,
        216,
        210,
        231,
        0,
        212,
        42,
        64
      ],
      "accounts": [
        {
          "name": "payer",
          "writable": true,
          "signer": true
        },
        {
          "name": "owner",
          "docs": [
            "position account's rent."
          ],
          "writable": true
        },
        {
          "name": "launch",
          "writable": true
        },
        {
          "name": "escrow",
          "writable": true
        },
        {
          "name": "mint"
        },
        {
          "name": "vault",
          "writable": true
        },
        {
          "name": "ownerToken",
          "writable": true
        },
        {
          "name": "position",
          "writable": true
        },
        {
          "name": "tokenProgram"
        },
        {
          "name": "associatedTokenProgram"
        },
        {
          "name": "systemProgram"
        }
      ],
      "args": []
    },
    {
      "name": "createLaunch",
      "docs": [
        "Create a token and open its curve. The whole supply is minted to the",
        "launch vault, then the mint and metadata authorities are revoked."
      ],
      "discriminator": [
        239,
        223,
        255,
        134,
        39,
        121,
        127,
        62
      ],
      "accounts": [
        {
          "name": "creator",
          "writable": true,
          "signer": true
        },
        {
          "name": "config"
        },
        {
          "name": "feeRecipient",
          "writable": true
        },
        {
          "name": "mint",
          "writable": true,
          "signer": true
        },
        {
          "name": "launch",
          "writable": true
        },
        {
          "name": "escrow",
          "writable": true
        },
        {
          "name": "vault",
          "writable": true
        },
        {
          "name": "tokenProgram"
        },
        {
          "name": "associatedTokenProgram"
        },
        {
          "name": "systemProgram"
        }
      ],
      "args": [
        {
          "name": "name",
          "type": "string"
        },
        {
          "name": "symbol",
          "type": "string"
        },
        {
          "name": "uri",
          "type": "string"
        }
      ]
    },
    {
      "name": "initializeConfig",
      "docs": [
        "One-time platform setup. Call this in the same transaction batch as",
        "the deploy: the first caller becomes admin."
      ],
      "discriminator": [
        208,
        127,
        21,
        1,
        194,
        190,
        196,
        70
      ],
      "accounts": [
        {
          "name": "admin",
          "writable": true,
          "signer": true
        },
        {
          "name": "config",
          "writable": true
        },
        {
          "name": "systemProgram"
        }
      ],
      "args": [
        {
          "name": "terms",
          "type": {
            "defined": {
              "name": "terms"
            }
          }
        },
        {
          "name": "feeRecipient",
          "type": "pubkey"
        },
        {
          "name": "pool",
          "type": {
            "defined": {
              "name": "poolSettings"
            }
          }
        }
      ]
    },
    {
      "name": "migrate",
      "docs": [
        "Create the liquidity pool. Anyone can call this once a launch has",
        "graduated; every account is pinned by the program, so the caller",
        "controls nothing but the timing.",
        "",
        "In one transaction: take the raise at the clearing price, take the",
        "graduation fee from it, wrap the rest, create a Raydium CPMM pool that",
        "opens at the clearing price, burn the reserved tokens the pool did not",
        "need, and burn the LP tokens so the liquidity can never be pulled.",
        "Buyers' overpayments stay in escrow until they claim."
      ],
      "discriminator": [
        155,
        234,
        231,
        146,
        236,
        158,
        162,
        30
      ],
      "accounts": [
        {
          "name": "payer",
          "docs": [
            "Pays the transaction fee only. Everything else comes from escrow."
          ],
          "writable": true,
          "signer": true
        },
        {
          "name": "config"
        },
        {
          "name": "feeRecipient",
          "writable": true
        },
        {
          "name": "launch",
          "writable": true
        },
        {
          "name": "escrow",
          "writable": true
        },
        {
          "name": "mint",
          "writable": true
        },
        {
          "name": "wsolMint"
        },
        {
          "name": "vault",
          "writable": true
        },
        {
          "name": "escrowWsol",
          "docs": [
            "and closed inside the instruction."
          ],
          "writable": true
        },
        {
          "name": "poolProgram"
        },
        {
          "name": "ammConfig"
        },
        {
          "name": "poolAuthority"
        },
        {
          "name": "poolState",
          "writable": true
        },
        {
          "name": "lpMint",
          "writable": true
        },
        {
          "name": "escrowLp",
          "docs": [
            "creator's associated token account, then emptied by the burn."
          ],
          "writable": true
        },
        {
          "name": "poolVaultMint",
          "writable": true
        },
        {
          "name": "poolVaultWsol",
          "writable": true
        },
        {
          "name": "createPoolFee",
          "writable": true
        },
        {
          "name": "observationState",
          "writable": true
        },
        {
          "name": "tokenProgram"
        },
        {
          "name": "token2022Program"
        },
        {
          "name": "associatedTokenProgram"
        },
        {
          "name": "systemProgram"
        },
        {
          "name": "rent"
        }
      ],
      "args": []
    },
    {
      "name": "refund",
      "docs": [
        "Return a position's SOL to its owner. Anyone can trigger it; the SOL",
        "always goes to the position owner. Two cases:",
        "- the sale ended without selling out: failed-sale fee",
        "- sold out but no pool was created within the grace period: no fee"
      ],
      "discriminator": [
        2,
        96,
        183,
        251,
        63,
        208,
        46,
        46
      ],
      "accounts": [
        {
          "name": "caller",
          "docs": [
            "Anyone; pays the transaction fee only."
          ],
          "signer": true
        },
        {
          "name": "owner",
          "docs": [
            "position account's rent."
          ],
          "writable": true
        },
        {
          "name": "config"
        },
        {
          "name": "feeRecipient",
          "writable": true
        },
        {
          "name": "launch",
          "writable": true
        },
        {
          "name": "escrow",
          "writable": true
        },
        {
          "name": "position",
          "writable": true
        },
        {
          "name": "systemProgram"
        }
      ],
      "args": []
    },
    {
      "name": "updateConfig",
      "docs": [
        "Admin-only. New terms apply to future launches only."
      ],
      "discriminator": [
        29,
        158,
        252,
        191,
        10,
        83,
        219,
        99
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true
        },
        {
          "name": "config",
          "writable": true
        }
      ],
      "args": [
        {
          "name": "update",
          "type": {
            "defined": {
              "name": "configUpdate"
            }
          }
        }
      ]
    }
  ],
  "accounts": [
    {
      "name": "config",
      "discriminator": [
        155,
        12,
        170,
        224,
        30,
        250,
        204,
        130
      ]
    },
    {
      "name": "launch",
      "discriminator": [
        144,
        51,
        51,
        163,
        206,
        85,
        213,
        38
      ]
    },
    {
      "name": "position",
      "discriminator": [
        170,
        188,
        143,
        228,
        122,
        64,
        247,
        208
      ]
    }
  ],
  "events": [
    {
      "name": "bought",
      "discriminator": [
        193,
        56,
        215,
        24,
        156,
        76,
        42,
        104
      ]
    },
    {
      "name": "claimed",
      "discriminator": [
        217,
        192,
        123,
        72,
        108,
        150,
        248,
        33
      ]
    },
    {
      "name": "graduated",
      "discriminator": [
        51,
        241,
        66,
        50,
        140,
        245,
        156,
        192
      ]
    },
    {
      "name": "launchCreated",
      "discriminator": [
        59,
        38,
        190,
        230,
        33,
        34,
        89,
        20
      ]
    },
    {
      "name": "migrated",
      "discriminator": [
        2,
        66,
        164,
        53,
        158,
        122,
        128,
        236
      ]
    },
    {
      "name": "refunded",
      "discriminator": [
        35,
        103,
        149,
        246,
        196,
        123,
        221,
        99
      ]
    }
  ],
  "errors": [
    {
      "code": 6000,
      "name": "unauthorized",
      "msg": "Only the admin can do this"
    },
    {
      "code": 6001,
      "name": "feeTooHigh",
      "msg": "Fee is above the hard cap"
    },
    {
      "code": 6002,
      "name": "invalidParams",
      "msg": "Invalid price or timing parameters"
    },
    {
      "code": 6003,
      "name": "paused",
      "msg": "Paused: no new launches or buys; refunds stay open"
    },
    {
      "code": 6004,
      "name": "invalidMetadata",
      "msg": "Name, symbol or URI is too long or empty"
    },
    {
      "code": 6005,
      "name": "buyTooSmall",
      "msg": "Buy is below the minimum size"
    },
    {
      "code": 6006,
      "name": "notActive",
      "msg": "Sale is not open for buys"
    },
    {
      "code": 6007,
      "name": "deadlinePassed",
      "msg": "Sale has ended"
    },
    {
      "code": 6008,
      "name": "slippageExceeded",
      "msg": "Slippage: fewer tokens than the minimum requested"
    },
    {
      "code": 6009,
      "name": "refundClosed",
      "msg": "Refunds open only after a sale ends without selling out"
    },
    {
      "code": 6010,
      "name": "notGraduated",
      "msg": "Sale has not sold out"
    },
    {
      "code": 6011,
      "name": "notMigrated",
      "msg": "Sale has not been moved to a pool yet"
    },
    {
      "code": 6012,
      "name": "invalidPoolAccount",
      "msg": "Pool account does not match the configured pool program"
    },
    {
      "code": 6013,
      "name": "escrowTooSmall",
      "msg": "Escrow is too small to fund a pool"
    },
    {
      "code": 6014,
      "name": "mathOverflow",
      "msg": "Math overflow"
    }
  ],
  "types": [
    {
      "name": "bought",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "launch",
            "type": "pubkey"
          },
          {
            "name": "buyer",
            "type": "pubkey"
          },
          {
            "name": "solPaid",
            "type": "u64"
          },
          {
            "name": "tokens",
            "type": "u64"
          },
          {
            "name": "price",
            "type": "u64"
          },
          {
            "name": "tokensSold",
            "type": "u64"
          },
          {
            "name": "solEscrowed",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "claimed",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "launch",
            "type": "pubkey"
          },
          {
            "name": "owner",
            "type": "pubkey"
          },
          {
            "name": "tokens",
            "type": "u64"
          },
          {
            "name": "solReturned",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "config",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "admin",
            "type": "pubkey"
          },
          {
            "name": "feeRecipient",
            "type": "pubkey"
          },
          {
            "name": "pool",
            "type": {
              "defined": {
                "name": "poolSettings"
              }
            }
          },
          {
            "name": "paused",
            "type": "bool"
          },
          {
            "name": "terms",
            "type": {
              "defined": {
                "name": "terms"
              }
            }
          },
          {
            "name": "bump",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "configUpdate",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "terms",
            "type": {
              "option": {
                "defined": {
                  "name": "terms"
                }
              }
            }
          },
          {
            "name": "feeRecipient",
            "type": {
              "option": "pubkey"
            }
          },
          {
            "name": "pool",
            "type": {
              "option": {
                "defined": {
                  "name": "poolSettings"
                }
              }
            }
          },
          {
            "name": "paused",
            "type": {
              "option": "bool"
            }
          },
          {
            "name": "admin",
            "type": {
              "option": "pubkey"
            }
          }
        ]
      }
    },
    {
      "name": "graduated",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "launch",
            "type": "pubkey"
          },
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "clearingPrice",
            "type": "u64"
          },
          {
            "name": "solEscrowed",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "launch",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "creator",
            "type": "pubkey"
          },
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "status",
            "type": {
              "defined": {
                "name": "launchStatus"
              }
            }
          },
          {
            "name": "terms",
            "type": {
              "defined": {
                "name": "terms"
              }
            }
          },
          {
            "name": "createdAt",
            "type": "i64"
          },
          {
            "name": "deadline",
            "type": "i64"
          },
          {
            "name": "graduatedAt",
            "type": "i64"
          },
          {
            "name": "clearingPrice",
            "docs": [
              "Price at the moment the sale sold out. Everyone pays this."
            ],
            "type": "u64"
          },
          {
            "name": "tokensSold",
            "docs": [
              "Tokens bought so far."
            ],
            "type": "u64"
          },
          {
            "name": "solEscrowed",
            "docs": [
              "Lamports the escrow owes buyers. Before the pool exists this is the",
              "sum of open positions' `sol_paid`; after, it is the sum of their",
              "unclaimed overpayments."
            ],
            "type": "u64"
          },
          {
            "name": "pool",
            "docs": [
              "Liquidity pool address, set at migration."
            ],
            "type": "pubkey"
          },
          {
            "name": "bump",
            "type": "u8"
          },
          {
            "name": "escrowBump",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "launchCreated",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "launch",
            "type": "pubkey"
          },
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "creator",
            "type": "pubkey"
          },
          {
            "name": "name",
            "type": "string"
          },
          {
            "name": "symbol",
            "type": "string"
          },
          {
            "name": "deadline",
            "type": "i64"
          },
          {
            "name": "startPrice",
            "type": "u64"
          },
          {
            "name": "floorPrice",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "launchStatus",
      "type": {
        "kind": "enum",
        "variants": [
          {
            "name": "active"
          },
          {
            "name": "graduated"
          },
          {
            "name": "migrated"
          }
        ]
      }
    },
    {
      "name": "migrated",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "launch",
            "type": "pubkey"
          },
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "pool",
            "type": "pubkey"
          },
          {
            "name": "poolSol",
            "type": "u64"
          },
          {
            "name": "poolTokens",
            "type": "u64"
          },
          {
            "name": "tokensBurned",
            "type": "u64"
          },
          {
            "name": "lpBurned",
            "type": "u64"
          },
          {
            "name": "fee",
            "type": "u64"
          },
          {
            "name": "clearingPrice",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "poolSettings",
      "docs": [
        "Where graduated launches get their liquidity pool. These are read live at",
        "migration time (not copied into launches) so the admin can react if the",
        "pool program changes its config or costs."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "program",
            "docs": [
              "Raydium CPMM program id."
            ],
            "type": "pubkey"
          },
          {
            "name": "ammConfig",
            "docs": [
              "Raydium AmmConfig account (fee tier) pools are created under."
            ],
            "type": "pubkey"
          },
          {
            "name": "rentReserveLamports",
            "docs": [
              "Lamports held back from the pool to pay rent for the pool's accounts.",
              "Raydium's own pool-creation fee is read from `amm_config` on top."
            ],
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "position",
      "docs": [
        "One buyer's stake in one launch."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "owner",
            "type": "pubkey"
          },
          {
            "name": "launch",
            "type": "pubkey"
          },
          {
            "name": "solPaid",
            "docs": [
              "What this buyer paid in. If the sale fails, this (minus the fee) comes",
              "back; if it sells out, everything above the clearing price comes back."
            ],
            "type": "u64"
          },
          {
            "name": "tokens",
            "docs": [
              "Tokens owed to this buyer once the pool exists."
            ],
            "type": "u64"
          },
          {
            "name": "bump",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "refunded",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "launch",
            "type": "pubkey"
          },
          {
            "name": "owner",
            "type": "pubkey"
          },
          {
            "name": "solReturned",
            "type": "u64"
          },
          {
            "name": "fee",
            "type": "u64"
          },
          {
            "name": "tokensReturned",
            "type": "u64"
          },
          {
            "name": "tokensSold",
            "type": "u64"
          },
          {
            "name": "solEscrowed",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "terms",
      "docs": [
        "Platform settings. Every launch copies these at creation, so changing",
        "them never alters the terms of a launch that is already live."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "failedRefundFeeBps",
            "docs": [
              "Fee on refunds after a sale ends without selling out."
            ],
            "type": "u16"
          },
          {
            "name": "graduationFeeBps",
            "docs": [
              "Platform cut of the raise when a sale sells out."
            ],
            "type": "u16"
          },
          {
            "name": "creationFeeLamports",
            "docs": [
              "Flat fee to create a launch."
            ],
            "type": "u64"
          },
          {
            "name": "durationSecs",
            "docs": [
              "How long the sale runs. The price reaches its floor at the end."
            ],
            "type": "i64"
          },
          {
            "name": "stepSecs",
            "docs": [
              "The price drops once every this many seconds."
            ],
            "type": "i64"
          },
          {
            "name": "migrationGraceSecs",
            "docs": [
              "If a sold-out launch has no pool within this window (for example the",
              "pool program is paused), buyers can refund in full."
            ],
            "type": "i64"
          },
          {
            "name": "totalSupply",
            "docs": [
              "Total token supply (base units)."
            ],
            "type": "u64"
          },
          {
            "name": "saleSupply",
            "docs": [
              "Tokens on sale; the rest is reserved for the pool, and whatever the",
              "pool does not need is burned."
            ],
            "type": "u64"
          },
          {
            "name": "startPrice",
            "docs": [
              "Opening price, lamports per 1,000 tokens."
            ],
            "type": "u64"
          },
          {
            "name": "floorPrice",
            "docs": [
              "Lowest price, reached at the last step."
            ],
            "type": "u64"
          }
        ]
      }
    }
  ]
};
