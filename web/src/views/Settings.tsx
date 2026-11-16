"use client"

import {
  ActionIcon,
  Alert,
  Button,
  Code,
  Fieldset,
  Group,
  Loader,
  NumberInput,
  SimpleGrid,
  Stack,
  Text,
  TextInput,
  Title,
} from "@mantine/core"
import { useDocumentTitle } from "@mantine/hooks"
import { IconPlus, IconTrash } from "@tabler/icons-react"
import { useState } from "react"
import useSWR from "swr"
import type { Config } from "@/lib/config"
import { bytes } from "@/lib/format"

type Schema = { type?: string; description?: string; properties?: Record<string, Schema> }
type Saved = { config: Config; path: string; schema: Schema }
type Field = { path: string[]; schema: Schema }
type Tree = Record<string, unknown>

function fields(schema: Schema, path: string[] = []): Field[] {
  return Object.entries(schema.properties ?? {}).flatMap(([key, property]) => {
    if (property.type === "object") return fields(property, [...path, key])
    return property.description ? [{ path: [...path, key], schema: property }] : []
  })
}

const get = (config: Config, path: string[]) => path.reduce((tree: Tree, key) => tree[key] as Tree, config) as unknown
function set(config: Config, path: string[], value: unknown) {
  const parent = path.slice(0, -1).reduce((tree: Tree, key) => tree[key] as Tree, config)
  parent[path[path.length - 1]] = value
}

export default function SettingsPage() {
  const { data, mutate } = useSWR<Saved>("/api/config")
  const cache = useSWR<{ dir: string; bytes: number }>("/api/cache")
  const [clearing, setClearing] = useState(false)
  const [draft, setDraft] = useState<Config>()
  const [status, setStatus] = useState<{ error?: string; saved?: boolean }>({})
  useDocumentTitle("Settings · GreenDots")
  if (!data) return <Loader />
  const config = draft ?? data.config
  const change = (update: (config: Config) => void) => {
    const next = structuredClone(config)
    update(next)
    setDraft(next)
    setStatus({})
  }
  const save = async () => {
    const response = await fetch("/api/config", { method: "PUT", body: JSON.stringify(config) })
    const body = await response.json()
    if (!response.ok) return setStatus({ error: body.error })
    await mutate(body, { revalidate: false })
    setDraft(undefined)
    setStatus({ saved: true })
  }
  const clear = async () => {
    setClearing(true)
    const response = await fetch("/api/cache", { method: "DELETE" })
    await cache.mutate(await response.json(), { revalidate: false })
    setClearing(false)
  }
  return (
    <Stack maw={900} mx="auto" gap="lg">
      <Group justify="space-between" align="baseline">
        <Title order={2}>Settings</Title>
        <Code>{data.path}</Code>
      </Group>
      <Fieldset legend="Sources">
        <Stack gap="xs">
          {config.sources.map((source, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: sources are edited in place
            <Group key={index} gap="xs" wrap="nowrap">
              <TextInput
                w={160}
                aria-label="Name"
                placeholder="network"
                value={source.name}
                onChange={(event) =>
                  change((c) => set(c, ["sources", String(index), "name"], event.currentTarget.value))
                }
              />
              <TextInput
                flex={1}
                aria-label="Path"
                placeholder="/media/greendots"
                value={source.path}
                onChange={(event) =>
                  change((c) => set(c, ["sources", String(index), "path"], event.currentTarget.value))
                }
              />
              <ActionIcon
                variant="subtle"
                color="gray"
                size="lg"
                aria-label="Delete"
                onClick={() => change((c) => void c.sources.splice(index, 1))}
              >
                <IconTrash size={18} />
              </ActionIcon>
            </Group>
          ))}
          <Button
            variant="default"
            leftSection={<IconPlus size={16} />}
            w="fit-content"
            onClick={() => change((c) => void c.sources.push({ name: "", path: "" }))}
          >
            Add
          </Button>
        </Stack>
      </Fieldset>
      <Fieldset legend="Options">
        <SimpleGrid cols={{ base: 1, sm: 2 }}>
          {fields(data.schema).map(({ path, schema }) =>
            schema.type === "string" ? (
              <TextInput
                key={path.join(".")}
                label={schema.description}
                value={String(get(config, path))}
                onChange={(event) => change((c) => set(c, path, event.currentTarget.value))}
              />
            ) : (
              <NumberInput
                key={path.join(".")}
                label={schema.description}
                min={0}
                value={Number(get(config, path))}
                onChange={(value) => change((c) => set(c, path, Number(value)))}
              />
            ),
          )}
        </SimpleGrid>
      </Fieldset>
      <Fieldset legend="Cache">
        <Group justify="space-between">
          <Text size="sm">
            <Code>{cache.data?.dir ?? "…"}</Code> {cache.data && bytes(cache.data.bytes)}
          </Text>
          <Button variant="light" color="red" loading={clearing} onClick={clear}>
            Clear
          </Button>
        </Group>
      </Fieldset>
      {status.error && (
        <Alert color="red" title="Not saved">
          <Text size="sm" style={{ whiteSpace: "pre-wrap" }}>
            {status.error}
          </Text>
        </Alert>
      )}
      <Group>
        <Button onClick={save} disabled={!draft}>
          Save
        </Button>
        {draft && (
          <Button variant="default" onClick={() => setDraft(undefined)}>
            Discard
          </Button>
        )}
        {status.saved && (
          <Text size="sm" c="dimmed">
            Saved
          </Text>
        )}
      </Group>
    </Stack>
  )
}
