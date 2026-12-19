"""The freelance app's own error types.

Each also inherits from ``ValueError``, so a caller that catches ``ValueError`` (the routes that turn a
refusal into a message for the page) keeps catching it.
"""


class FreelanceError(Exception):
    """Base for every error the freelance app raises on purpose."""


class InvoiceError(FreelanceError, ValueError):
    """An invoice could not be made from what was asked; the message says why, for the page."""


class ContractDraftError(FreelanceError, ValueError):
    """The model's answer could not be read as a contract."""


class NoFreePrefixError(FreelanceError, ValueError):
    """Every invoice-number prefix a new client could take is already in use."""
