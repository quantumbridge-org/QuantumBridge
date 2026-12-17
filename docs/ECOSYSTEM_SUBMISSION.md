# QuantumBridge Testnet ecosystem submission

Submit after RC1 completes a live testnet transfer and independent receipt
verification. Replace `[TESTNET URL]` and `[REPOSITORY URL]` with approved
public links. List only the networks and routes exercised in RC1.

## Testnet contracts

| Testnet | HTLCv3 | Deployment receipt | Block |
| --- | --- | --- | ---: |
| QRL 2.0 RC1 | [Contract](https://explorer.qrl.dev/address/QbD9689e8B11fFB1c41Fa621B0Dd277a29f0676C915b526A1D15240D03862e4aFBEDD19Ca511FCACF2185130bEde180bD152448a1A217d2aB0e14fA92324cBdB9) | [Transaction](https://explorer.qrl.dev/transaction/0x479c6af86194f65fc443379e36cf7d9f7ac789628643a6d2562ca2dd44675544e25256ec4b7c3a0c512c6256b4d8db3ccc328fb8dbd317ff0727f1b2dcca5d8a) | 6792 |
| Ethereum Sepolia | [Contract](https://sepolia.etherscan.io/address/0x3f49aCa1F65b3d31271016396Df450CFa816418D) | [Transaction](https://sepolia.etherscan.io/tx/0x3e40734a328e6dbf129ca65a24f3598ae6920db09a1d8468a6eda77f5b0b7233) | 12349311 |

Both deployments returned the expected HTLCv3 runtime and delivery gas
policy in live reads. The completed rehearsal is recorded below.

## Live testnet swap proof

| Testnet | HTLCv3 contract | Lock | Claim |
| --- | --- | --- | --- |
| Ethereum Sepolia | [HTLCv3](https://sepolia.etherscan.io/address/0x3f49aCa1F65b3d31271016396Df450CFa816418D) | [Lock](https://sepolia.etherscan.io/tx/0x7afdfba34e3527eae3ceaac10f26448ee070a6055a78a27ac38963c41b07b4ea) | [Claim, block 12358572](https://sepolia.etherscan.io/tx/0xd75530ddbc3b2c771cabf799bc559cda0671e7aceaa560e435e8ce1dc680016d) |
| QRL 2.0 RC1 | [HTLCv3](https://explorer.qrl.dev/address/QbD9689e8B11fFB1c41Fa621B0Dd277a29f0676C915b526A1D15240D03862e4aFBEDD19Ca511FCACF2185130bEde180bD152448a1A217d2aB0e14fA92324cBdB9) | [Lock](https://explorer.qrl.dev/transaction/0x114052386ad10af46493cf1197823819b85f0b212444a44afae0aa3c1d88c1bc469d6eb3dd63c7acae6f0ca6d527614435825bd98b83bbdbcec35ddc8e229eb0) | [Claim, block 8809](https://explorer.qrl.dev/transaction/0x44b3bc8b68fe265f663bcef4a46f4e3e6801bec74bba2415bce2f11b076acda5015ef1db008eb581c9afab6a53467fa18702eb087b378cfd7d51adab6654c8fb) |

The two disposable testnet parties exchanged 0.001 Sepolia ETH for 1.01
RC1 QRL. Both locks were finalized before settlement. Both claim receipts
returned status 1 and matched their canonical blocks. The local rehearsal
ledger recorded the embedded 100 bps fee as `10000000000000000 qrlWei` (0.01 QRL).

The operator controlled both parties and authorized a one-off testnet
exception to the first-reveal timing margin. Production finality policy
was unchanged.

## QRL Ecosystem directory

- **Name** QuantumBridge (Testnet)
- **Category** DeFi / cross-chain swaps
- **Website** [TESTNET URL]
- **Source code** [REPOSITORY URL]

**English**

QuantumBridge is an open-source QuantaSwap fork for self-custodial atomic
swaps between Ethereum Sepolia assets and QRL Testnet. The Gateway can use
Circle CCTP for native USDC and Mayan for eligible non-USDC routes into
Sepolia. It independently checks finalized hub delivery before asking for
a fresh, maker-signed QRL quote and separate wallet approval. The interface
tracks recovery, refunds and deferred credits. Availability depends on the
enabled testnet routes. Use test tokens only.

**العربية**

QuantumBridge مشروع مفتوح المصدر مبني على QuantaSwap. يتيح مبادلات ذرية
بحفظ ذاتي بين أصول Ethereum Sepolia وشبكة QRL التجريبية. تدعم البوابة
Circle CCTP لنقل USDC الأصلي وMayan للأصول الأخرى ضمن المسارات المؤهلة.
تتحقق البوابة من نهائية وصول الأموال إلى Sepolia قبل طلب عرض QRL موقّع
من صانع السوق وموافقة منفصلة من المحفظة. تعرض الواجهة حالة الرحلة
والاسترداد والأرصدة المؤجلة. يعتمد التوفر على المسارات التجريبية المفعّلة.
استخدم رموز الاختبار فقط.

Paste the following schema-v6 entry into `projects/active/quantumbridge.yaml`
after replacing the publisher, public links and dates. Update availability
if the RC1 deployment is not publicly reachable.
[Directory submission guide](https://github.com/theqrl-community/qrl-ecosystem-index/blob/main/CONTRIBUTING.md).

```yaml
id: quantumbridge
name: QuantumBridge (Testnet)
project_type: application
primary_category: interoperability-messaging-data
secondary_categories: [finance]
capabilities: [atomic-swap, wallet-connector]
platforms: [web]
keywords: [cross-chain, htlc, testnet]
maturity: beta
availability: limited
qrl_relationship: native
qrl_support:
  - generation: '2.0'
    environments: [testnet]
description: >
  Self-custodial atomic swaps between Sepolia and QRL Testnet, with
  independently verified hub receipts for enabled gateway routes.
publisher:
  name: "[PUBLISHER]"
source_availability: full
repositories:
  - id: main
    role: client
    url: "[REPOSITORY URL]"
    license: GPL-3.0
links:
  - type: application
    url: "[TESTNET URL]"
    platform: web
    primary: true
listed_at: "YYYY-MM-DD"
data_updated_at: "YYYY-MM-DD"
```

## QRL Discord

**English** QuantumBridge Testnet RC1 is open for feedback. Try a Sepolia–QRL
atomic swap or an enabled Gateway route. Please share which step you reached
and any error text with sensitive information removed. Test tokens only.
[TESTNET URL] · [REPOSITORY URL]

**العربية** النسخة التجريبية RC1 من QuantumBridge متاحة للتقييم. جرّب
مبادلة ذرية بين Sepolia وQRL أو أحد مسارات البوابة المفعّلة. شارك الخطوة
التي وصلت إليها ورسالة الخطأ بعد إزالة البيانات الحساسة. استخدم رموز
الاختبار فقط. [TESTNET URL] · [REPOSITORY URL]

## X

**English** QuantumBridge Testnet RC1 brings self-custodial swaps between
Sepolia and QRL Testnet, with verified hub receipts for enabled Gateway routes.
Try it with test tokens and share feedback. [TESTNET URL]

**العربية** جرّب QuantumBridge RC1 للمبادلات بحفظ ذاتي بين Sepolia وشبكة
QRL التجريبية، مع تحقق مستقل من إيصالات مسارات البوابة المفعّلة.
استخدم رموز الاختبار وشاركنا ملاحظاتك. [TESTNET URL]
