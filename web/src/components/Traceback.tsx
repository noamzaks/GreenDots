import { Alert, Box, Text } from "@mantine/core"
import { IconAlertTriangle } from "@tabler/icons-react"
import { errorTitle, failureLocation } from "@/lib/failures"

export function Traceback({ title, traceback, onClose }: { title?: string; traceback: string; onClose?: () => void }) {
  const location = failureLocation(traceback)
  const where = location && `${location.path}:${location.line}`
  return (
    <Alert
      color="red"
      icon={<IconAlertTriangle />}
      p="sm"
      withCloseButton={!!onClose}
      onClose={onClose}
      closeButtonLabel="Hide"
      title={title ?? `${errorTitle(traceback)}${where ? ` · ${where}` : ""}`}
    >
      <Box mah={160} style={{ overflow: "auto", display: "flex", flexDirection: "column-reverse" }}>
        <Text size="xs" ff="monospace" style={{ whiteSpace: "pre-wrap" }}>
          {traceback}
        </Text>
      </Box>
    </Alert>
  )
}
