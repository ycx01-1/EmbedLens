#include "stm32f1xx_hal.h"
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

extern UART_HandleTypeDef huart1;

typedef struct {
    float line_error;
    int32_t ir[5];
    float left_speed;
    float right_speed;
    float left_pwm;
    float right_pwm;
    float battery_voltage;
    float mcu_temperature;
    uint32_t loop_time_us;
    int32_t rssi;
    uint32_t latency_ms;
} EmbedLensInputs;

/* 主机写入并在控制环中实际生效的调参值。 */
typedef struct {
    float kp;
    float ki;
    float kd;
    float target_speed;
} EmbedLensTuning;

/* 设备端安全限幅：即使主机被篡改，也不会采用越界参数。 */
static const EmbedLensTuning EMBEDLENS_LIMITS = {8.0f, 4.0f, 4.0f, 1.2f};

static EmbedLensTuning g_tuning = {1.8f, 0.08f, 0.32f, 0.65f};

static uint32_t embedlens_sequence;
static bool embedlens_tx_busy;
static char embedlens_tx_frame[1024];

static bool embedlens_ack_busy;
static char embedlens_ack_frame[384];

#define EMBEDLENS_RX_LINE_MAX 256
static char embedlens_rx_line[EMBEDLENS_RX_LINE_MAX];
static uint16_t embedlens_rx_length;

/*
 * 20–50 Hz 遥测任务，不要放在硬实时中断里。
 * 需要开启 MCU 浮点 printf，或把浮点替换为定点整数。
 * 链路慢时丢弃本帧，绝不阻塞电机控制环。
 */
void EmbedLens_SendTelemetry(const EmbedLensInputs *input)
{
    if (embedlens_tx_busy || input == NULL) {
        return;
    }

    const uint32_t sequence = ++embedlens_sequence;
    const int length = snprintf(
        embedlens_tx_frame,
        sizeof(embedlens_tx_frame),
        "{\"protocol\":\"embedlens/1\",\"type\":\"telemetry\","
        "\"deviceId\":\"stm32f103-line-car\",\"timestamp\":%lu,\"sequence\":%lu,"
        "\"signals\":{\"line.error\":%.4f,\"sensor.ir1\":%ld,\"sensor.ir2\":%ld,"
        "\"sensor.ir3\":%ld,\"sensor.ir4\":%ld,\"sensor.ir5\":%ld,"
        "\"motor.leftSpeed\":%.4f,\"motor.rightSpeed\":%.4f,"
        "\"motor.leftPwm\":%.2f,\"motor.rightPwm\":%.2f,"
        "\"power.voltage\":%.3f,\"mcu.temperature\":%.2f,"
        "\"mcu.loopTime\":%lu,\"link.rssi\":%ld,\"link.latency\":%lu},"
        "\"parameters\":{\"kp\":%.4f,\"ki\":%.4f,\"kd\":%.4f,\"targetSpeed\":%.4f},"
        "\"pins\":["
        "{\"id\":\"PA0\",\"mode\":\"ADC1_IN0\",\"level\":%ld},"
        "{\"id\":\"PA1\",\"mode\":\"ADC1_IN1\",\"level\":%ld},"
        "{\"id\":\"PA2\",\"mode\":\"ADC1_IN2\",\"level\":%ld},"
        "{\"id\":\"PA3\",\"mode\":\"ADC1_IN3\",\"level\":%ld},"
        "{\"id\":\"PA4\",\"mode\":\"ADC1_IN4\",\"level\":%ld},"
        "{\"id\":\"PA8\",\"mode\":\"TIM1_CH1\",\"level\":%.2f},"
        "{\"id\":\"PA11\",\"mode\":\"TIM1_CH4\",\"level\":%.2f},"
        "{\"id\":\"PB0\",\"mode\":\"ADC1_IN8\",\"level\":%.3f}]}\n",
        (unsigned long)HAL_GetTick(), (unsigned long)sequence,
        input->line_error,
        (long)input->ir[0], (long)input->ir[1], (long)input->ir[2], (long)input->ir[3], (long)input->ir[4],
        input->left_speed, input->right_speed, input->left_pwm, input->right_pwm,
        input->battery_voltage, input->mcu_temperature,
        (unsigned long)input->loop_time_us, (long)input->rssi,
        (unsigned long)input->latency_ms,
        g_tuning.kp, g_tuning.ki, g_tuning.kd, g_tuning.target_speed,
        (long)input->ir[0], (long)input->ir[1], (long)input->ir[2], (long)input->ir[3], (long)input->ir[4],
        input->left_pwm, input->right_pwm, input->battery_voltage);

    if (length <= 0 || length >= (int)sizeof(embedlens_tx_frame)) {
        return;
    }

    embedlens_tx_busy = true;
    if (HAL_UART_Transmit_DMA(&huart1, (uint8_t *)embedlens_tx_frame, (uint16_t)length) != HAL_OK) {
        embedlens_tx_busy = false;
    }
}

/* 在 HAL_UART_TxCpltCallback 中当 huart1 发送完成时调用。 */
void EmbedLens_OnTxComplete(void)
{
    embedlens_tx_busy = false;
    embedlens_ack_busy = false;
}

/* 只读访问：控制环直接使用这里的调参值。 */
const EmbedLensTuning *EmbedLens_GetTuning(void)
{
    return &g_tuning;
}

static bool embedlens_json_string(const char *json, const char *key, char *out, size_t out_size)
{
    char needle[32];
    snprintf(needle, sizeof(needle), "\"%s\"", key);
    const char *cursor = strstr(json, needle);
    if (cursor == NULL) {
        return false;
    }
    cursor = strchr(cursor + strlen(needle), ':');
    if (cursor == NULL) {
        return false;
    }
    cursor = strchr(cursor, '"');
    if (cursor == NULL) {
        return false;
    }
    cursor++;
    const char *end = strchr(cursor, '"');
    if (end == NULL) {
        return false;
    }
    const size_t length = (size_t)(end - cursor);
    if (length == 0 || length >= out_size) {
        return false;
    }
    memcpy(out, cursor, length);
    out[length] = '\0';
    return true;
}

static bool embedlens_json_number(const char *json, const char *key, float *value)
{
    char needle[32];
    snprintf(needle, sizeof(needle), "\"%s\"", key);
    const char *cursor = strstr(json, needle);
    if (cursor == NULL) {
        return false;
    }
    cursor = strchr(cursor + strlen(needle), ':');
    if (cursor == NULL) {
        return false;
    }
    char *end = NULL;
    const float parsed = strtof(cursor + 1, &end);
    if (end == cursor + 1) {
        return false;
    }
    *value = parsed;
    return true;
}

static float embedlens_clamp(float value, float limit)
{
    if (value < 0.0f) {
        return 0.0f;
    }
    return value > limit ? limit : value;
}

/*
 * 处理一行主机命令。只接受 parameter.set，并对其逐项限幅。
 * 无论接受与否都必须回复 parameter.ack，主机据此判断真实生效值。
 */
static void EmbedLens_HandleLine(char *line)
{
    if (line == NULL || strstr(line, "\"parameter.set\"") == NULL) {
        return;
    }

    char request_id[48] = "";
    if (!embedlens_json_string(line, "requestId", request_id, sizeof(request_id))) {
        return;
    }

    char applied[160] = "";
    char rejected[160] = "";
    bool first_applied = true;
    bool first_rejected = true;

    const struct {
        const char *key;
        float *target;
        float limit;
    } fields[] = {
        {"kp", &g_tuning.kp, EMBEDLENS_LIMITS.kp},
        {"ki", &g_tuning.ki, EMBEDLENS_LIMITS.ki},
        {"kd", &g_tuning.kd, EMBEDLENS_LIMITS.kd},
        {"targetSpeed", &g_tuning.target_speed, EMBEDLENS_LIMITS.target_speed},
    };

    for (size_t index = 0; index < sizeof(fields) / sizeof(fields[0]); index++) {
        float requested = 0.0f;
        if (!embedlens_json_number(line, fields[index].key, &requested)) {
            continue;
        }
        const float safe = embedlens_clamp(requested, fields[index].limit);
        *fields[index].target = safe;

        char entry[40];
        snprintf(entry, sizeof(entry), "%s\"%s\":%.4f", first_applied ? "" : ",", fields[index].key, safe);
        strncat(applied, entry, sizeof(applied) - strlen(applied) - 1);
        first_applied = false;

        if (safe != requested) {
            snprintf(entry, sizeof(entry), "%s{\"key\":\"%s\",\"reason\":\"clamped\"}",
                     first_rejected ? "" : ",", fields[index].key);
            strncat(rejected, entry, sizeof(rejected) - strlen(rejected) - 1);
            first_rejected = false;
        }
    }

    if (embedlens_ack_busy) {
        return;
    }
    const int length = snprintf(
        embedlens_ack_frame, sizeof(embedlens_ack_frame),
        "{\"protocol\":\"embedlens/1\",\"type\":\"parameter.ack\",\"requestId\":\"%s\","
        "\"applied\":{%s},\"rejected\":[%s]}\n",
        request_id, applied, rejected);
    if (length <= 0 || length >= (int)sizeof(embedlens_ack_frame)) {
        return;
    }
    embedlens_ack_busy = true;
    if (HAL_UART_Transmit_DMA(&huart1, (uint8_t *)embedlens_ack_frame, (uint16_t)length) != HAL_OK) {
        embedlens_ack_busy = false;
    }
}

/*
 * 把串口收到的每个字节喂给这里（HAL_UART_RxCpltCallback 或 DMA 空闲回调）。
 * 只做缓存与换行切分，不做复杂运算，保证中断足够短。
 */
void EmbedLens_OnRxByte(uint8_t byte)
{
    if (byte == '\r') {
        return;
    }
    if (byte == '\n' || embedlens_rx_length >= EMBEDLENS_RX_LINE_MAX - 1) {
        embedlens_rx_line[embedlens_rx_length] = '\0';
        EmbedLens_HandleLine(embedlens_rx_line);
        embedlens_rx_length = 0;
        return;
    }
    embedlens_rx_line[embedlens_rx_length++] = (char)byte;
}
