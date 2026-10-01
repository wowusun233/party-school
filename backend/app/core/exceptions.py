"""Domain-specific exceptions with associated HTTP status codes."""


class AppException(Exception):
    """Base application exception.

    All custom exceptions inherit from this so exception handlers can catch
    them uniformly.
    """

    def __init__(self, detail: str, status_code: int = 400) -> None:
        self.detail = detail
        self.status_code = status_code
        super().__init__(detail)


class NotFoundException(AppException):
    """The requested resource does not exist (HTTP 404)."""

    def __init__(self, detail: str = "资源未找到") -> None:
        super().__init__(detail=detail, status_code=404)


class BadRequestException(AppException):
    """The request is malformed or invalid (HTTP 400)."""

    def __init__(self, detail: str = "请求参数错误") -> None:
        super().__init__(detail=detail, status_code=400)


class ForbiddenException(AppException):
    """The authenticated user lacks permission (HTTP 403)."""

    def __init__(self, detail: str = "无权限访问") -> None:
        super().__init__(detail=detail, status_code=403)


class UnauthorizedException(AppException):
    """Authentication is missing or invalid (HTTP 401)."""

    def __init__(self, detail: str = "未登录或登录已过期") -> None:
        super().__init__(detail=detail, status_code=401)


class ConflictException(AppException):
    """The request conflicts with the current server state (HTTP 409)."""

    def __init__(self, detail: str = "资源冲突") -> None:
        super().__init__(detail=detail, status_code=409)
