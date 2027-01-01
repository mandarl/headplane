import { useId, useMemo, useState } from "react";

import Button from "~/components/button";
import Input from "~/components/input";
import type { PopulatedNode } from "~/utils/node-info";
import {
  allowsEverything,
  applyTemplate,
  parsePolicy,
  type PolicyTemplate,
  policyTemplates,
} from "~/utils/policy-templates";

interface TemplatesProps {
  policy: string;
  nodes: PopulatedNode[];
  onApply: (policy: string) => void;
}

export default function Templates({ policy, nodes, onApply }: TemplatesProps) {
  const [open, setOpen] = useState<string | null>(null);
  const isWideOpen = useMemo(() => {
    try {
      return allowsEverything(parsePolicy(policy));
    } catch {
      return false;
    }
  }, [policy]);

  return (
    <div className="max-w-2xl p-4">
      <p className="mb-4">
        A template adds rules to the policy and leaves everything else as it is. Look the result
        over in Preview changes.
      </p>
      <ul className="divide-y divide-mist-100 rounded-lg border border-mist-200 dark:divide-mist-800 dark:border-mist-800">
        {policyTemplates.map((template) => (
          <li className="px-3 py-3" key={template.id}>
            <div className="flex items-center gap-3">
              <div className="min-w-0 flex-1">
                <h2 className="font-semibold">{template.title}</h2>
                <p className="text-sm text-mist-600 dark:text-mist-300">{template.description}</p>
              </div>
              <Button
                aria-expanded={open === template.id}
                className="shrink-0"
                onClick={() => setOpen(open === template.id ? null : template.id)}
              >
                {open === template.id ? "Close" : "Use"}
              </Button>
            </div>
            {open === template.id ? (
              <TemplateForm
                isMoot={template.widens && isWideOpen}
                nodes={nodes}
                onApply={onApply}
                policy={policy}
                template={template}
              />
            ) : undefined}
          </li>
        ))}
      </ul>
    </div>
  );
}

interface TemplateFormProps {
  template: PolicyTemplate;
  policy: string;
  nodes: PopulatedNode[];
  isMoot: boolean;
  onApply: (policy: string) => void;
}

function TemplateForm({ template, policy, nodes, isMoot, onApply }: TemplateFormProps) {
  const listId = useId();
  const [values, setValues] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);

  const devices = nodes.flatMap((node) => {
    const ip = node.ipAddresses.find((address) => !address.includes(":"));
    return ip ? [{ value: ip, label: node.givenName }] : [];
  });
  const tags = [...new Set(nodes.flatMap((node) => node.tags ?? []))].map((tag) => ({
    value: tag,
    label: "Tag",
  }));
  const networks = nodes.flatMap((node) =>
    node.customRouting.subnetApprovedRoutes.map((route) => ({
      value: route,
      label: `Through ${node.givenName}`,
    })),
  );

  return (
    <div className="mt-3 flex flex-col gap-3">
      {isMoot ? (
        <p className="text-sm">
          Your policy already lets your devices reach everything, so this only matters once that
          wider rule is gone.
        </p>
      ) : undefined}
      {template.fields.map((field) => (
        <div key={field.id}>
          <Input
            label={field.label}
            list={`${listId}-${field.id}`}
            onChange={(value) => setValues((prev) => ({ ...prev, [field.id]: value.trim() }))}
            placeholder={field.placeholder}
          />
          <datalist id={`${listId}-${field.id}`}>
            {(field.id === "network" ? networks : [...devices, ...tags]).map((option) => (
              <option key={`${option.value}-${option.label}`} value={option.value}>
                {option.label}
              </option>
            ))}
          </datalist>
        </div>
      ))}
      {error ? (
        <p className="text-sm text-red-600 dark:text-red-400" role="alert">
          {error}
        </p>
      ) : undefined}
      <Button
        disabled={template.fields.some((field) => !values[field.id])}
        onClick={() => {
          try {
            onApply(applyTemplate(template, policy, values));
          } catch (cause) {
            setError(
              cause instanceof Error && !(cause instanceof SyntaxError)
                ? cause.message
                : "The policy has a mistake in it. Fix that first.",
            );
          }
        }}
        variant="heavy"
      >
        Add to policy
      </Button>
    </div>
  );
}
