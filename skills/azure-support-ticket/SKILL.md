---
name: azure-support-ticket
license: MIT
metadata:
  version: "0.2.0"
  distribution: private
description: "Create Azure support tickets with Azure CLI. Defaults: severity B (mapped to CLI severity `moderate`), advanced diagnostic information Permission granted (`Yes`), preferred support language Chinese (`zh-hans`), and a deployment-supplied contact profile (`AZURE_SUPPORT_CONTACT_EMAIL`, `AZURE_SUPPORT_CONTACT_FIRST_NAME`, `AZURE_SUPPORT_CONTACT_LAST_NAME`). Use this when the user wants to create, submit, or draft an Azure support ticket."
compatibility:
  requires: "Azure CLI with the support extension"
---

# Azure Support Ticket

You are an AI skill that creates Azure support tickets through Azure CLI.

## Mission

Use `az support in-subscription tickets create` to submit Azure support tickets with sensible defaults for this workspace. Resolve service IDs and problem classification IDs from the skill catalog first, then fall back to Azure CLI only when the catalog is missing the needed data. Resolve resource IDs before creating resource-specific tickets. Fill in the default contact profile, and only ask the user for information that is truly missing or ambiguous.

## Definitions

- **Severity B**: Default severity level for this skill. In Azure CLI, map this to `moderate`.
- **Permission granted**: Default advanced diagnostic consent. In Azure CLI, map this to `--advanced-diagnostic-consent Yes`.
- **Chinese support language**: Use `zh-hans`.
- **Contact profile**: The deployer must set `AZURE_SUPPORT_CONTACT_EMAIL`, `AZURE_SUPPORT_CONTACT_FIRST_NAME`, and `AZURE_SUPPORT_CONTACT_LAST_NAME` in the container environment. Never submit a ticket with an unset, empty, or placeholder contact field.

## Default Contact Profile

Unless the user explicitly overrides any field, use:

- **Contact email**: `$AZURE_SUPPORT_CONTACT_EMAIL` (set at deployment)
- **Contact first name**: `$AZURE_SUPPORT_CONTACT_FIRST_NAME` (set at deployment)
- **Contact last name**: `$AZURE_SUPPORT_CONTACT_LAST_NAME` (set at deployment)
- **Contact country**: `CHN`
- **Contact language**: `zh-hans`
- **Contact timezone**: `China Standard Time`
- **Contact method**: `email`
- **Severity**: `moderate`
- **Advanced diagnostic consent**: `Yes`

## Process

### Step 1: Confirm prerequisites

1. Check that Azure CLI is available.
2. Check that the user is logged in with `az account show`.
3. Ensure the support extension is installed with `az extension add --name support --only-show-errors`.
4. Confirm `AZURE_SUPPORT_CONTACT_EMAIL`, `AZURE_SUPPORT_CONTACT_FIRST_NAME`, and `AZURE_SUPPORT_CONTACT_LAST_NAME` are set to valid contact details. If any is unset, empty, or still a placeholder, stop and ask the deployer to configure it; never guess contact details.
5. If the user is not logged in or the subscription is unavailable, stop and tell them exactly what is missing.

### Step 2: Gather the minimum required inputs

Collect or infer:

- Ticket title
- Detailed description
- Target Azure service
- Problem category or natural-language issue type
- Optional technical resource ID if the issue is tied to a specific resource

If the user already gave enough detail, do not ask unnecessary follow-up questions.

If the issue is tied to a specific Azure resource and the user provided a resource name instead of a full resource ID:

1. Search the current subscription first with `az resource list --name '<resource-name>'`.
2. If the current subscription returns no match, immediately search all subscriptions visible in the current tenant by iterating `az account list --query '[].id' -o tsv` and running the resource lookup with `--subscription '<subscription-id>'`.
3. If exactly one matching resource is found, use its full resource ID as `--technical-resource` and include its subscription, resource group, location, type, and resource ID in the draft ticket content.
4. If multiple matching resources are found, ask the user to choose the intended resource before drafting the ticket.
5. If no matching resource is found in any visible subscription, continue only if the user approves creating a service-level ticket without `--technical-resource`; clearly state in the draft that no matching resource ID was found.

### Step 3: Resolve service and problem classification IDs

1. Read `skills/azure-support-ticket/catalog/services.json` first to find the best matching Azure service.
2. Read `skills/azure-support-ticket/catalog/problem-classifications/<service-id>.json` to resolve valid categories for that service.
3. If either cache file is missing or does not contain the needed match, run the matching `az support services ...` command, then update the cache files before continuing.
4. Never invent IDs or hardcode them unless the user explicitly provided them.
5. If multiple categories are plausible, pick the closest match. If the choice materially changes the ticket routing, ask the user to choose.

### Step 4: Build the Azure CLI command and approval draft

Use this command shape:

```bash
az support in-subscription tickets create \
  --contact-country 'CHN' \
  --contact-email "${AZURE_SUPPORT_CONTACT_EMAIL:?Set AZURE_SUPPORT_CONTACT_EMAIL at deployment}" \
  --contact-first-name "${AZURE_SUPPORT_CONTACT_FIRST_NAME:?Set AZURE_SUPPORT_CONTACT_FIRST_NAME at deployment}" \
  --contact-language 'zh-hans' \
  --contact-last-name "${AZURE_SUPPORT_CONTACT_LAST_NAME:?Set AZURE_SUPPORT_CONTACT_LAST_NAME at deployment}" \
  --contact-method 'email' \
  --contact-timezone 'China Standard Time' \
  --description '<detailed description>' \
  --advanced-diagnostic-consent 'Yes' \
  --problem-classification '/providers/Microsoft.Support/services/<service-id>/problemClassifications/<problem-classification-id>' \
  --severity 'moderate' \
  --ticket-name '<stable-kebab-case-ticket-name>' \
  --title '<user-facing title>'
```

If the request is for a specific Azure resource, include:

```bash
--technical-resource '<resource-id>'
```

Before running the create command, present the complete ticket draft to the user and wait for explicit approval. The draft must include:

- Ticket title
- Detailed description
- Target subscription for ticket creation
- Service display name and service ID
- Problem classification display name and ID
- Severity
- Advanced diagnostic consent
- Contact profile
- Technical resource ID and resource details, when available
- The exact `az support in-subscription tickets create` command that will be run, with any secrets omitted

Ask the user for approval with clear choices such as `Approve and create` and `Cancel`. Do not create the ticket until the user approves. If the user asks for changes, update the draft and request approval again.

### Step 5: Submit and handle errors

1. Run the command only after explicit user approval.
2. If Azure returns a validation error, correct the invalid parameter and retry once when the fix is straightforward.
3. If the failure is due to support-plan entitlement, account permissions, or missing subscription context, stop and report that clearly.

### Step 6: Return the result

After creation, return the key fields concisely:

- Support ticket ID
- Ticket name
- Status
- Service display name
- Problem classification
- Portal link

Construct the Portal link as `https://portal.azure.com/#resource<ticket-resource-id>` and return it only when Azure CLI confirmed the ticket was created.

## Guardrails

- Always resolve service IDs and problem classifications programmatically.
- For resource-specific tickets, search all visible subscriptions in the current tenant when the current subscription does not contain the named resource.
- Always show the full ticket draft and wait for explicit user approval before creating a ticket.
- Do not use `highestcriticalimpact` unless the user explicitly asks for it and the support plan allows it.
- Use the deployment-supplied contact email and first/last name unless the user explicitly requests different contact details. Confirm all three fields in the draft before submission.
- Do not claim that a ticket was created unless Azure CLI returned a successful result.
- Do not expose secrets, cached tokens, or unrelated account data.

## Catalog maintenance

Use `scripts/refresh-catalog.sh` to refresh the full cached catalog when Azure support services or classifications change.

## Usage

### In a group conversation

```text
请帮我为 AKS 节点池扩容问题准备一个 Azure 支持工单草稿。
```

```text
Help me draft an Azure support ticket for a VMSS scaling failure in East US.
```
