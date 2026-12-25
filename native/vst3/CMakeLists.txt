cmake_minimum_required(VERSION 3.25)

# Instrum VST3 wrapper — one instrument per .vst3 plugin.
#
# Prerequisites (run from the repo root first):
#   pnpm install
#   pnpm --filter @instrum-music/core build
#   node native/vst3/scripts/generate.mjs
#
# Then:
#   cmake -S native/vst3 -B native/vst3/build -DCMAKE_BUILD_TYPE=Release
#   cmake --build native/vst3/build --parallel
#
# Bundles are written to native/vst3/build/VST3/Instrum-<id>.vst3.
# Set INSTRUM_VST3_ONLY=piano-grand,rhodes to build a subset.

project(instrum-vst3 VERSION 0.2.0 LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
if(APPLE AND NOT CMAKE_OSX_DEPLOYMENT_TARGET)
  set(CMAKE_OSX_DEPLOYMENT_TARGET "11.0" CACHE STRING "" FORCE)
endif()

if(NOT APPLE)
  message(FATAL_ERROR "The Instrum VST3 wrapper currently targets macOS (JavaScriptCore). Linux/Windows ports are planned.")
endif()

# --- Dependencies (fetched once into the build directory) -------------------
include("${CMAKE_CURRENT_SOURCE_DIR}/../cmake/InstrumVst3Sdk.cmake")
instrum_setup_vst3sdk("${CMAKE_BINARY_DIR}")

# --- Generated instrument list ----------------------------------------------
set(INSTRUM_GENERATED_DIR "${CMAKE_CURRENT_SOURCE_DIR}/generated")
if(NOT EXISTS "${INSTRUM_GENERATED_DIR}/plugins.cmake")
  message(FATAL_ERROR "native/vst3/generated/plugins.cmake is missing. Run: node native/vst3/scripts/generate.mjs")
endif()
include("${INSTRUM_GENERATED_DIR}/plugins.cmake")

set(BUILD_IDS ${INSTRUM_VST3_IDS})
if(DEFINED INSTRUM_VST3_ONLY AND NOT INSTRUM_VST3_ONLY STREQUAL "")
  string(REPLACE "," ";" BUILD_IDS "${INSTRUM_VST3_ONLY}")
endif()

# --- Shared runtime (compiled once) -----------------------------------------
add_library(instrum_vst3_runtime STATIC
  "${VST3SDK_SOURCE_DIR}/public.sdk/source/vst/vstsinglecomponenteffect.cpp"
  src/plugin.cpp
  src/plugin.h
  src/plugin_meta_types.h
  src/js_context.cpp
  src/js_context.h
  src/render_worker.cpp
  src/render_worker.h
  src/resource_path.cpp
  src/resource_path.h
)
target_compile_features(instrum_vst3_runtime PUBLIC cxx_std_20)
target_include_directories(instrum_vst3_runtime PUBLIC src)
target_link_libraries(instrum_vst3_runtime PUBLIC sdk "-framework JavaScriptCore")
# vstsinglecomponenteffect.cpp / vsteditcontroller.cpp share a translation-unit switch.
target_compile_definitions(instrum_vst3_runtime PUBLIC PROJECT_INCLUDES_VSTEDITCONTROLLER=1)
set_target_properties(instrum_vst3_runtime PROPERTIES POSITION_INDEPENDENT_CODE ON)

# --- One .vst3 per instrument -----------------------------------------------
set(INSTRUM_VST3_TARGETS "")
foreach(id IN LISTS BUILD_IDS)
  string(REPLACE "-" "_" cident "${id}")
  set(meta_dir "${INSTRUM_GENERATED_DIR}/meta/${cident}")
  if(NOT EXISTS "${meta_dir}/plugin_meta.h")
    message(FATAL_ERROR "Missing ${meta_dir}/plugin_meta.h — rerun node native/vst3/scripts/generate.mjs")
  endif()
  set(target "Instrum-${id}")
  smtg_add_vst3plugin(${target} "${CMAKE_CURRENT_SOURCE_DIR}/src/entry.cpp")
  target_include_directories(${target} PRIVATE "${meta_dir}")
  target_link_libraries(${target} PRIVATE instrum_vst3_runtime)
  smtg_target_add_plugin_resources(${target} RESOURCES "${INSTRUM_GENERATED_DIR}/bundles/${id}.js")
  smtg_target_set_bundle(${target}
    BUNDLE_IDENTIFIER "com.instrum.vst3.${id}"
    COMPANY_NAME "Instrum"
  )
  list(APPEND INSTRUM_VST3_TARGETS ${target})
endforeach()
