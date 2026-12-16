/**
 * Provider 层错误：带 HTTP 状态码，路由不需要按错误文案猜 400/404/502。
 * - 400：参数/配置/图片格式问题
 * - 404：对象不存在
 * - 501：缺少可选 SDK（云存储依赖未安装）
 * - 502：云端/网络失败
 */
export class ImageProviderError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number = 400
  ) {
    super(message)
    this.name = 'ImageProviderError'
  }
}
