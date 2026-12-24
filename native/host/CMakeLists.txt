cmake_minimum_required(VERSION 3.25)

# instrum-host — headless VST3 host helper.
# Scans installed VST3 bundles, inspects their parameters and renders MIDI
# events through them offline to a WAV file. Used by `instrum` to load and
# render third-party VST3 instruments, and to verify the Instrum VST3 wrapper.
#
#   cmake -S native/host -B native/host/build -DCMAKE_BUILD_TYPE=Release
#   cmake --build native/host/build --parallel
#   native/host/build/instrum-host scan --json

project(instrum-host VERSION 0.2.0 LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
if(APPLE AND NOT CMAKE_OSX_DEPLOYMENT_TARGET)
  set(CMAKE_OSX_DEPLOYMENT_TARGET "11.0" CACHE STRING "" FORCE)
endif()

if(NOT APPLE)
  message(FATAL_ERROR "instrum-host currently targets macOS. Linux/Windows ports are planned.")
endif()

include("${CMAKE_CURRENT_SOURCE_DIR}/../cmake/InstrumVst3Sdk.cmake")
instrum_setup_vst3sdk("${CMAKE_BINARY_DIR}")

set(INSTRUM_HOST_SDK_SOURCES
  "${VST3SDK_SOURCE_DIR}/public.sdk/source/vst/hosting/module_mac.mm"
  "${VST3SDK_SOURCE_DIR}/public.sdk/source/vst/hosting/plugprovider.cpp"
  "${VST3SDK_SOURCE_DIR}/public.sdk/source/vst/hosting/connectionproxy.cpp"
  "${VST3SDK_SOURCE_DIR}/public.sdk/source/common/memorystream.cpp"
)
set_source_files_properties("${VST3SDK_SOURCE_DIR}/public.sdk/source/vst/hosting/module_mac.mm" PROPERTIES COMPILE_FLAGS "-fobjc-arc")

add_executable(instrum-host
  ${INSTRUM_HOST_SDK_SOURCES}
  src/main.cpp
  src/json.cpp
  src/json.h
  src/wav_writer.cpp
  src/wav_writer.h
)
target_compile_features(instrum-host PRIVATE cxx_std_20)
target_compile_definitions(instrum-host PRIVATE INSTRUM_HOST_VERSION="${PROJECT_VERSION}")
target_link_libraries(instrum-host PRIVATE
  sdk_hosting
  sdk
  base
  pluginterfaces
  "-framework Foundation"
  "-framework CoreFoundation"
)
set_target_properties(instrum-host PROPERTIES RUNTIME_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}")

# JavaScriptCore uses JIT only when the process carries the allow-jit entitlement;
# without it every render runs in the slow interpreter. Re-sign ad-hoc after linking.
if(APPLE)
  add_custom_command(TARGET instrum-host POST_BUILD
    COMMAND codesign --force --sign - --entitlements "${CMAKE_CURRENT_SOURCE_DIR}/entitlements.plist" "$<TARGET_FILE:instrum-host>"
    COMMENT "Signing instrum-host with JavaScriptCore JIT entitlements"
  )
endif()
