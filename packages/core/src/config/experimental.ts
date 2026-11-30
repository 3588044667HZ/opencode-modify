export * as ConfigExperimental from "./experimental"

import { Schema } from "effect"
import { Catalog } from "../catalog"
import { Policy as PolicyV2 } from "../policy"

// Each core domain exports the policy actions it supports. Adding an action to
// this union makes it valid in authored config while keeping Policy generic.
export const PolicyAction = Schema.Union([Catalog.PolicyActions])

export class Policy extends Schema.Class<Policy>("ConfigV2.Experimental.Policy")({
  ...PolicyV2.Info.fields,
  action: PolicyAction,
}) {}

export class Mcp extends Schema.Class<Mcp>("ConfigV2.Experimental.MCP")({
  enabled: Schema.Boolean.pipe(Schema.optional).annotate({
    description: "Enable the V2 MCP runtime. V1 MCP must not own the same servers.",
  }),
}) {}

export class Experimental extends Schema.Class<Experimental>("ConfigV2.Experimental")({
  policies: Policy.pipe(Schema.Array, Schema.optional),
  mcp: Mcp.pipe(Schema.optional),
}) {}
