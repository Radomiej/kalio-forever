//! Validation and rate limiting for device commands that create or extend chat sessions.
use serde_json::{json, Value};
use std::{
    collections::{HashMap, VecDeque},
    time::{Duration, Instant},
};

pub(crate) const MAX_PROMPT_BYTES: usize = 8 * 1024;
pub(crate) const MAX_TITLE_CHARS: usize = 80;
pub(crate) const MAX_SESSION_ID_BYTES: usize = 128;
pub(crate) const WINDOW: Duration = Duration::from_secs(60);
pub(crate) const CREATE_LIMIT: usize = 6;
pub(crate) const MESSAGE_LIMIT: usize = 20;

pub(crate) const OPTIONS_LIMIT: usize = 30;
pub(crate) const MAX_OPTION_ID_BYTES: usize = 128;

pub(crate) struct CreateRequest {
    pub(crate) prompt: String,
    pub(crate) title: Option<String>,
    pub(crate) mode: &'static str,
    /// personaId, workflowId, projectId, executionProfileId: validated shape only; the host checks them against its options.
    pub(crate) ids: Vec<(&'static str, String)>,
}
pub(crate) struct MessageRequest {
    pub(crate) session_id: String,
    pub(crate) content: String,
}

fn text(frame: &Value, key: &str, max_bytes: usize) -> Result<String, &'static str> {
    let Some(raw) = frame[key].as_str() else {
        return Err("invalid_prompt");
    };
    let value = raw.trim();
    if value.is_empty() || value.contains('\0') {
        return Err("invalid_prompt");
    }
    if value.len() > max_bytes {
        return Err("prompt_too_long");
    }
    Ok(value.to_owned())
}

fn option_id(frame: &Value, key: &'static str) -> Result<Option<String>, &'static str> {
    match frame.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(id))
            if !id.is_empty()
                && id.len() <= MAX_OPTION_ID_BYTES
                && id.bytes().all(|c| {
                    c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-' | b':' | b'.')
                }) =>
        {
            Ok(Some(id.clone()))
        }
        Some(_) => Err("invalid_option"),
    }
}

pub(crate) fn validate_create(frame: &Value) -> Result<CreateRequest, &'static str> {
    let mode = match frame.get("mode") {
        None | Some(Value::Null) => "chat",
        Some(Value::String(m)) if m == "chat" => "chat",
        Some(Value::String(m)) if m == "workflow" => "workflow",
        Some(_) => return Err("invalid_mode"),
    };
    let mut ids = Vec::new();
    for key in ["personaId", "workflowId", "projectId", "executionProfileId"] {
        if let Some(id) = option_id(frame, key)? {
            ids.push((key, id));
        }
    }
    let prompt = text(frame, "prompt", MAX_PROMPT_BYTES)?;
    let title = match frame.get("title") {
        None | Some(Value::Null) => None,
        Some(Value::String(raw)) => {
            let title = raw.trim();
            if title.chars().count() > MAX_TITLE_CHARS || title.chars().any(char::is_control) {
                return Err("invalid_title");
            }
            (!title.is_empty()).then(|| title.to_owned())
        }
        Some(_) => return Err("invalid_title"),
    };
    Ok(CreateRequest {
        prompt,
        title,
        mode,
        ids,
    })
}

pub(crate) fn validate_message(frame: &Value) -> Result<MessageRequest, &'static str> {
    let session_id = frame["sessionId"]
        .as_str()
        .filter(|id| {
            !id.is_empty()
                && id.len() <= MAX_SESSION_ID_BYTES
                && id
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
        })
        .ok_or("invalid_session")?;
    let content = text(frame, "content", MAX_PROMPT_BYTES)?;
    Ok(MessageRequest {
        session_id: session_id.to_owned(),
        content,
    })
}

pub(crate) fn rejection(instance: &str, request_id: &str, command: &str, reason: &str) -> Value {
    json!({"v":1,"type":"session.rejected","instanceId":instance,"requestId":request_id,"payload":{"command":command,"reason":reason}})
}

/// Sliding-window limiter keyed by device and command; survives device reconnects.
#[derive(Default)]
pub(crate) struct RateLimits(HashMap<String, VecDeque<Instant>>);

impl RateLimits {
    /// Records the attempt and returns false when the device exceeded `limit` in the last window.
    pub(crate) fn allow(
        &mut self,
        device: &str,
        command: &str,
        limit: usize,
        now: Instant,
    ) -> bool {
        let hits = self.0.entry(format!("{device}\0{command}")).or_default();
        while hits
            .front()
            .is_some_and(|at| now.duration_since(*at) >= WINDOW)
        {
            hits.pop_front();
        }
        if hits.len() >= limit {
            return false;
        }
        hits.push_back(now);
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn create_accepts_trimmed_prompt_and_optional_title() {
        let ok = validate_create(&json!({"prompt":"  hi  ","title":" T "})).unwrap();
        assert_eq!((ok.prompt.as_str(), ok.title.as_deref()), ("hi", Some("T")));
        assert!(validate_create(&json!({"prompt":"hi","title":"   "}))
            .unwrap()
            .title
            .is_none());
    }

    #[test]
    fn create_rejects_missing_empty_nul_oversize_and_bad_title() {
        let big = "a".repeat(MAX_PROMPT_BYTES + 1);
        let exact = "a".repeat(MAX_PROMPT_BYTES);
        assert!(validate_create(&json!({"prompt":exact})).is_ok());
        for (frame, reason) in [
            (json!({}), "invalid_prompt"),
            (json!({"prompt":5}), "invalid_prompt"),
            (json!({"prompt":"   "}), "invalid_prompt"),
            (json!({"prompt":"a\u{0}b"}), "invalid_prompt"),
            (json!({"prompt":big}), "prompt_too_long"),
            (json!({"prompt":"x","title":5}), "invalid_title"),
            (json!({"prompt":"x","title":"a\nb"}), "invalid_title"),
            (
                json!({"prompt":"x","title":"t".repeat(MAX_TITLE_CHARS + 1)}),
                "invalid_title",
            ),
        ] {
            assert_eq!(validate_create(&frame).err(), Some(reason), "{frame}");
        }
    }

    #[test]
    fn create_validates_mode_and_option_ids() {
        let ok = validate_create(&json!({"prompt":"x","mode":"workflow","workflowId":"wf-1","projectId":"system:none","executionProfileId":"api:abc.1"})).unwrap();
        assert_eq!(ok.mode, "workflow");
        assert_eq!(ok.ids.len(), 3);
        assert_eq!(
            validate_create(&json!({"prompt":"x"})).unwrap().mode,
            "chat"
        );
        assert_eq!(
            validate_create(&json!({"prompt":"x","mode":"other"})).err(),
            Some("invalid_mode")
        );
        for bad in [
            json!(5),
            json!(""),
            json!("a b"),
            json!("x".repeat(MAX_OPTION_ID_BYTES + 1)),
            json!("a\"/"),
        ] {
            assert_eq!(
                validate_create(&json!({"prompt":"x","personaId":bad})).err(),
                Some("invalid_option")
            );
        }
    }

    #[test]
    fn size_limit_counts_utf8_bytes_not_characters() {
        let multibyte = "ł".repeat(MAX_PROMPT_BYTES / 2 + 1);
        assert_eq!(
            validate_create(&json!({"prompt":multibyte})).err(),
            Some("prompt_too_long")
        );
    }

    #[test]
    fn message_requires_safe_session_id_and_content() {
        assert!(validate_message(&json!({"sessionId":"abc_-9","content":"hi"})).is_ok());
        for frame in [
            json!({"content":"hi"}),
            json!({"sessionId":"","content":"hi"}),
            json!({"sessionId":"a/b","content":"hi"}),
            json!({"sessionId":"x".repeat(MAX_SESSION_ID_BYTES + 1),"content":"hi"}),
        ] {
            assert_eq!(validate_message(&frame).err(), Some("invalid_session"));
        }
        assert_eq!(
            validate_message(&json!({"sessionId":"a","content":""})).err(),
            Some("invalid_prompt")
        );
    }

    #[test]
    fn rate_limit_is_per_device_and_command_and_slides() {
        let mut limits = RateLimits::default();
        let t0 = Instant::now();
        for _ in 0..CREATE_LIMIT {
            assert!(limits.allow("a", "session.create", CREATE_LIMIT, t0));
        }
        assert!(!limits.allow("a", "session.create", CREATE_LIMIT, t0));
        assert!(limits.allow("b", "session.create", CREATE_LIMIT, t0));
        assert!(limits.allow("a", "session.message", MESSAGE_LIMIT, t0));
        assert!(limits.allow("a", "session.create", CREATE_LIMIT, t0 + WINDOW));
    }
}
