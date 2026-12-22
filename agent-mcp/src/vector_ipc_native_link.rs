//! Native VectorIPC binding for Task's MCP sidecar client.
//!
//! This is a thin, synchronous implementation of the existing BlockingLinkFactory
//! and BlockingChannel interfaces. The MCP client's dedicated worker thread owns
//! these objects; no native call runs on Tokio's reactor. The SDK performs all
//! framing and platform security; the product owns JSON/auth/correlation policy.
//!
//! Module registration and the default-OFF Cargo feature belong to integration.

use std::time::Duration;
use vectoripc::{Channel, Endpoint, Error, Message, Phase, Status};

use crate::vector_ipc_client::{
    BlockingChannel, BlockingLinkFactory, LinkError, ReceivedFrame, STATUS_BUFFER_TOO_SMALL,
};

#[derive(Default, Clone, Copy)]
pub(crate) struct NativeLinkFactory;

impl BlockingLinkFactory for NativeLinkFactory {
    fn connect(
        &self,
        endpoint: &str,
        timeout_ms: u32,
    ) -> Result<Box<dyn BlockingChannel>, LinkError> {
        let endpoint = Endpoint::new(endpoint).map_err(convert_error)?;
        let channel =
            Channel::connect(&endpoint, bounded_duration(timeout_ms)?).map_err(convert_error)?;
        Ok(Box::new(NativeChannel {
            channel: Some(channel),
        }))
    }
}

/// A single transport channel, exclusively owned by the MCP client's worker.
struct NativeChannel {
    channel: Option<Channel>,
}

impl BlockingChannel for NativeChannel {
    fn send(
        &mut self,
        operation: u32,
        correlation_id: u64,
        payload: &[u8],
        timeout_ms: u32,
    ) -> Result<(), LinkError> {
        let timeout = bounded_duration(timeout_ms)?;
        let message = Message::request(operation, correlation_id).map_err(convert_error)?;
        self.channel
            .as_mut()
            .ok_or_else(closed_channel)?
            .send(&message, payload, timeout)
            .map_err(convert_error)
    }

    fn receive(&mut self, buffer: &mut [u8], timeout_ms: u32) -> Result<ReceivedFrame, LinkError> {
        let timeout = bounded_duration(timeout_ms)?;
        // The buffer belongs to vector_ipc_client and is fixed to the
        // product response cap (128 KiB). Never allocate from frame lengths.
        let (header, bytes) = self
            .channel
            .as_mut()
            .ok_or_else(closed_channel)?
            .receive(buffer, timeout)
            .map_err(convert_error)?;
        Ok(ReceivedFrame {
            kind: header.kind().to_raw(),
            flags: header.flags().bits(),
            operation: header.operation(),
            correlation_id: header.correlation_id(),
            payload_len: bytes.len(),
        })
    }

    fn close(&mut self) {
        // Drop only on worker thread and only after an operation returned.
        self.channel.take();
    }
}

fn bounded_duration(timeout_ms: u32) -> Result<Duration, LinkError> {
    if timeout_ms == 0 || timeout_ms > vectoripc::TIMEOUT_MAX_MS {
        return Err(LinkError::new(
            Status::InvalidArgument.to_raw(),
            Phase::None.to_raw(),
            0,
        ));
    }
    Ok(Duration::from_millis(u64::from(timeout_ms)))
}

fn closed_channel() -> LinkError {
    LinkError::new(Status::NotConnected.to_raw(), Phase::None.to_raw(), 0)
}

fn convert_error(error: Error) -> LinkError {
    match error {
        Error::Transport(error) => LinkError::new(
            error.status().to_raw(),
            error.phase().to_raw(),
            error.platform_code(),
        ),
        Error::BufferTooSmall { .. } => {
            LinkError::new(STATUS_BUFFER_TOO_SMALL, Phase::ReadPayload.to_raw(), 0)
        }
        Error::InvalidEndpoint => LinkError::new(
            Status::InvalidEndpoint.to_raw(),
            Phase::Endpoint.to_raw(),
            0,
        ),
        Error::InvalidTimeout
        | Error::InvalidOperation(_)
        | Error::InvalidKind(_)
        | Error::InvalidFlags(_) => {
            LinkError::new(Status::InvalidArgument.to_raw(), Phase::None.to_raw(), 0)
        }
        Error::DeadlineExpired => LinkError::new(Status::Timeout.to_raw(), Phase::None.to_raw(), 0),
        Error::PayloadTooLarge { .. } => LinkError::new(
            Status::PayloadTooLarge.to_raw(),
            Phase::WritePayload.to_raw(),
            0,
        ),
        Error::Protocol(_) => LinkError::new(
            Status::ProtocolInvalid.to_raw(),
            Phase::ReadHeader.to_raw(),
            0,
        ),
        Error::AbiMismatch { .. } => {
            LinkError::new(Status::Internal.to_raw(), Phase::None.to_raw(), 0)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn invalid_timeout_refuses_to_enter_native_io() {
        assert!(bounded_duration(0).is_err());
        assert!(bounded_duration(vectoripc::TIMEOUT_MAX_MS + 1).is_err());
        assert_eq!(bounded_duration(1).unwrap(), Duration::from_millis(1));
    }

    #[test]
    fn closed_channel_fails_without_dereferencing_native_handle() {
        let mut channel = NativeChannel { channel: None };
        assert_eq!(
            channel.send(0x100, 1, b"request", 100).unwrap_err().status,
            Status::NotConnected.to_raw()
        );
        assert_eq!(
            channel.receive(&mut [0u8; 10], 100).unwrap_err().status,
            Status::NotConnected.to_raw()
        );
        channel.close();
    }

    #[test]
    fn native_error_classes_preserve_public_contract() {
        assert_eq!(
            convert_error(Error::BufferTooSmall {
                header: vectoripc::MessageHeader::new(
                    vectoripc::MessageKind::Response,
                    vectoripc::MessageFlags::NONE,
                    0x100,
                    1,
                    32
                )
                .unwrap(),
                capacity: 10,
            })
            .status,
            STATUS_BUFFER_TOO_SMALL
        );
        assert_eq!(
            convert_error(Error::InvalidEndpoint).status,
            Status::InvalidEndpoint.to_raw()
        );
        assert_eq!(
            convert_error(Error::DeadlineExpired).status,
            Status::Timeout.to_raw()
        );
    }
}
