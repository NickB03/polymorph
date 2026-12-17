'use client'

import { useMemo, useState } from 'react'

import { UseChatHelpers } from '@ai-sdk/react'
import { Copy, ExternalLink, ThumbsDown, ThumbsUp } from 'lucide-react'
import { toast } from 'sonner'

import { buildTraceUrl } from '@/lib/observability/trace-url'
import type { SearchResultItem } from '@/lib/types'
import type { UIDataTypes, UIMessage, UITools } from '@/lib/types/ai'
import { cn, isChatLoading } from '@/lib/utils'
import { processCitations } from '@/lib/utils/citation'
import { isVoiceEnabled } from '@/lib/voice/config'

import { useUnderTheHood } from '@/hooks/use-under-the-hood'

import { Button } from './ui/button'
import { SpeakButton } from './voice/speak-button'
import { RetryButton } from './retry-button'

interface MessageActionsProps {
  message: string
  messageId: string
  traceId?: string
  feedbackScore?: number | null
  reload?: () => Promise<void | string | null | undefined>
  chatId?: string
  className?: string
  status?: UseChatHelpers<UIMessage<unknown, UIDataTypes, UITools>>['status']
  visible?: boolean
  citationMaps?: Record<string, Record<number, SearchResultItem>>
  /** True only when the viewer owns the chat; gates the trace link. */
  isOwner?: boolean
}

export function MessageActions({
  message,
  messageId,
  traceId,
  feedbackScore: initialFeedbackScore,
  reload,
  chatId,
  className,
  status,
  visible = true,
  citationMaps,
  isOwner = false
}: MessageActionsProps) {
  const [feedbackScore, setFeedbackScore] = useState<number | null>(
    initialFeedbackScore ?? null
  )
  const mappedMessage = useMemo(() => {
    if (!message) return ''
    return processCitations(message, citationMaps || {})
  }, [message, citationMaps])

  const [isSubmittingFeedback, setIsSubmittingFeedback] = useState(false)
  const isLoading = isChatLoading(status)
  const { enabled: isUnderTheHoodOn } = useUnderTheHood()
  // Visitors never get a trace link, whatever their switch says.
  const traceUrl =
    isOwner && isUnderTheHoodOn && traceId ? buildTraceUrl(traceId) : null

  // Keep the element mounted during loading to preserve layout; otherwise skip rendering.
  if (!visible && !isLoading) {
    return null
  }

  async function handleCopy() {
    await navigator.clipboard.writeText(mappedMessage)
    toast.success('Message copied to clipboard')
  }

  async function handleFeedback(score: number) {
    if (isSubmittingFeedback) return

    setIsSubmittingFeedback(true)
    try {
      const response = await fetch('/api/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          score,
          messageId
        })
      })

      if (response.ok) {
        setFeedbackScore(score)
        toast.success(
          score === 1
            ? 'Thanks for the feedback!'
            : 'Thanks for letting us know!'
        )
      } else if (response.status === 401) {
        toast.error('Sign in to send feedback')
      } else {
        console.error('Failed to submit feedback')
        toast.error('Failed to submit feedback')
      }
    } catch (error) {
      console.error('Error submitting feedback:', error)
      toast.error('Failed to submit feedback')
    } finally {
      setIsSubmittingFeedback(false)
    }
  }

  return (
    <div
      aria-hidden={!visible}
      className={cn(
        'flex flex-wrap items-center gap-0 self-end transition-opacity duration-200',
        visible ? 'opacity-100' : 'pointer-events-none opacity-0 invisible',
        className
      )}
    >
      {reload && <RetryButton reload={reload} messageId={messageId} />}
      <Button
        variant="ghost"
        size="icon"
        onClick={handleCopy}
        className="rounded-full h-8 w-8"
        aria-label="Copy message"
      >
        <Copy size={14} />
      </Button>
      {isVoiceEnabled() && <SpeakButton text={mappedMessage} />}
      {(feedbackScore === null || feedbackScore === 1) && (
        <Button
          variant="ghost"
          size="icon"
          onClick={() => handleFeedback(1)}
          disabled={isSubmittingFeedback || feedbackScore === 1}
          className="rounded-full h-8 w-8"
          aria-label="Helpful"
        >
          <ThumbsUp
            size={14}
            className={feedbackScore === 1 ? 'fill-current' : ''}
          />
        </Button>
      )}
      {(feedbackScore === null || feedbackScore === -1) && (
        <Button
          variant="ghost"
          size="icon"
          onClick={() => handleFeedback(-1)}
          disabled={isSubmittingFeedback || feedbackScore === -1}
          className="rounded-full h-8 w-8"
          aria-label="Not helpful"
        >
          <ThumbsDown
            size={14}
            className={feedbackScore === -1 ? 'fill-current' : ''}
          />
        </Button>
      )}
      {traceUrl && (
        <Button
          asChild
          variant="ghost"
          size="icon"
          className="rounded-full h-8 w-8"
        >
          <a
            href={traceUrl}
            target="_blank"
            rel="noopener noreferrer"
            aria-label="Open trace"
            title="Open trace"
          >
            <ExternalLink size={14} />
          </a>
        </Button>
      )}
    </div>
  )
}
