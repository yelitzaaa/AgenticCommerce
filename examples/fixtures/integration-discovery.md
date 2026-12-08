# Synthetic ERP integration discovery notes

Prepared 2026-12-07. All names, systems, order IDs, and references are fictional. This document is the entire supplied scope: it contains no application source, credentials, live endpoint configuration, or current runtime evidence. References under `example.invalid` identify fictional documents and must not be contacted.

## Systems and ownership

The fictional Northstar Commerce storefront exchanges orders and inventory with the fictional Ledger ERP. Alex Rivera is the Commerce integration owner; Priya Shah is the ERP platform owner; Jordan Lee owns business acceptance. No PIM, WMS, payment, shipping, tax, or other integration is established by these notes. Their absence here does not establish their absence from the wider project.

## Order export: Commerce to ERP

Alex's implementation note dated 2026-12-02 reports a partial order-export implementation. It states that a queued exporter sends order-header and line-item messages. Acknowledgment handling and safe retry/reconciliation are incomplete. No corresponding code is supplied, so these are reported implementation facts rather than direct source observations. The deployed revision is unknown.

Contract reference: logical document `order-export-v1`, recorded at `https://example.invalid/contracts/order-export-v1`. Alex reports that Commerce order number maps to ERP external order reference, and SKU/quantity map to ERP item/quantity. Customer identity, tax rounding, discounts, cancellations, duplicate detection, and error mappings are not agreed. Trigger timing is described only as queued; schedule and service-level target are unknown.

Proposed business acceptance, owned by Jordan: one accepted synthetic order creates exactly one ERP order; a repeated delivery does not duplicate it; rejected payloads produce an actionable reconciliation record. These criteria are proposals awaiting Jordan's confirmation and do not establish existing behavior.

## Inventory import: ERP to Commerce

Jordan requests inventory availability updates from ERP to Commerce. No source or implementation statement for this flow is supplied. Its implementation is not observed in this scope. Do not label it missing from the whole project or infer that it is already implemented.

The contract/version, product identifier mapping, stock/source mapping, update frequency, backorder rules, deletion semantics, retry behavior, and implementation owner are unknown. Jordan owns clarification of the expected availability/backorder behavior; implementation ownership remains unassigned.

## Environment access and runtime evidence

| Environment | Access evidence | Runtime evidence |
| --- | --- | --- |
| Local | No ERP access information supplied; access unknown | No current check, configured runtime, or application source supplied |
| ERP sandbox | Priya records an access request for Alex on 2026-12-05; provisioning is pending | Only the historic report below is supplied |
| Staging | Access unknown; no request/provisioning evidence supplied | No current execution evidence supplied |
| Production | Access unknown and outside this discovery request | No production checks authorized or supplied |

Logical credential reference only: `ERP_SANDBOX_ORDER_EXPORT`. No secret value, file path, or authorization to retrieve one is supplied. A reference does not establish that the credential exists, is usable, or grants the requested access.

## Historic supplied check report

Fictional report `erp-order-smoke-2026-10-18`, maintained by Priya and referenced as `https://example.invalid/reports/erp-order-smoke-2026-10-18`, states that synthetic order `ORD-SYNTH-001` was acknowledged once in the ERP sandbox on 2026-10-18. The tested source revision, runtime versions, command, identity/access scope, and retry coverage are not recorded.

Treat this as a historic supplied report, not a check executed by this workflow, current access verification, or evidence that the current candidate works. It does not resolve today's pending sandbox access request.

## Next actions and blocking status

| Action | Named owner | Blocking status |
| --- | --- | --- |
| Supply scoped order-export code and its revision to verify the reported partial implementation | Alex Rivera | Blocks source-backed design and implementation assessment |
| Confirm sandbox access request outcome without sharing credentials | Priya Shah | Blocks any future authorized sandbox check; does not block document discovery |
| Confirm order-export contract and unresolved mappings with ERP | Alex Rivera with Priya Shah | Blocks implementation of acknowledgment/retry behavior |
| Confirm inventory availability/backorder acceptance criteria | Jordan Lee | Blocks inventory design |
| Assign an inventory implementation owner and supply any existing contract/code | Unassigned | Blocks implementation planning; report the ownership gap |
| Define a bounded future check against a known source revision once access/runtime are established | Alex Rivera | Blocks current runtime verification; no check is authorized now |
